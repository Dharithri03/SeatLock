import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createTestHarness, requestJson, requestRaw, type TestHarness } from './helpers';

function extractCookieValue(setCookieHeader: string | string[] | number | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : typeof setCookieHeader === 'string'
      ? [setCookieHeader]
      : [];
  for (const item of list) {
    const firstPart = item.split(';')[0] ?? '';
    const eq = firstPart.indexOf('=');
    if (eq > 0 && firstPart.slice(0, eq).trim() === name) {
      return decodeURIComponent(firstPart.slice(eq + 1).trim());
    }
  }
  return '';
}

describe('Google & GitHub OAuth 2.0 Backend Flows', () => {
  let harness: TestHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.close();
      harness = null;
    }
  });

  it('reports provider availability and redirects cleanly when credentials are not configured', async () => {
    harness = await createTestHarness();

    const providers = await requestJson(harness, '/api/auth/providers');
    assert.equal(providers.status, 200);
    assert.deepEqual(providers.body, { google: false, github: false });

    const gRedirect = await requestRaw(harness, '/api/auth/oauth/google');
    assert.equal(gRedirect.status, 302);
    assert.equal(gRedirect.headers.location, '/login?oauth_error=not_configured&provider=google');

    const ghRedirect = await requestRaw(harness, '/api/auth/oauth/github');
    assert.equal(ghRedirect.status, 302);
    assert.equal(ghRedirect.headers.location, '/login?oauth_error=not_configured&provider=github');
  });

  it('completes Google OAuth 2.0 flow end-to-end with state verification and session cookie', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock-google-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-123',
            email: 'oauth-user@example.com',
            email_verified: true,
            name: 'Google User',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    harness = await createTestHarness({
      configOverrides: {
        googleClientId: 'test-google-id',
        googleClientSecret: 'test-google-secret',
      },
      oauthFetch: mockFetch,
    });

    const startRes = await requestRaw(harness, '/api/auth/oauth/google');
    assert.equal(startRes.status, 302);
    const authUrl = new URL(String(startRes.headers.location));
    assert.equal(authUrl.origin, 'https://accounts.google.com');
    assert.equal(authUrl.searchParams.get('client_id'), 'test-google-id');
    const state = authUrl.searchParams.get('state');
    assert.ok(state && state.length >= 32);

    const stateCookie = extractCookieValue(startRes.headers['set-cookie'], 'seatlock_oauth_state');
    assert.ok(stateCookie.length > 0);

    // Tampered state must be rejected
    const badCb = await requestRaw(harness, `/api/auth/oauth/google/callback?code=abc&state=tampered`, {
      headers: { cookie: `seatlock_oauth_state=${encodeURIComponent(stateCookie)}` },
    });
    assert.equal(badCb.status, 302);
    assert.equal(badCb.headers.location, '/login?oauth_error=invalid_state&provider=google');

    // Valid state completes login and sets seatlock_token cookie
    const okCb = await requestRaw(
      harness,
      `/api/auth/oauth/google/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      {
        headers: { cookie: `seatlock_oauth_state=${encodeURIComponent(stateCookie)}` },
      },
    );
    assert.equal(okCb.status, 302);
    assert.equal(okCb.headers.location, '/');

    const sessionToken = extractCookieValue(okCb.headers['set-cookie'], 'seatlock_token');
    assert.ok(sessionToken.length > 0);

    const meRes = await requestJson(harness, '/api/auth/me', {
      headers: { cookie: `seatlock_token=${encodeURIComponent(sessionToken)}` },
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.user.email, 'oauth-user@example.com');
    assert.equal(meRes.body.user.name, 'Google User');

    // OAuth-only accounts cannot be logged into with a password
    const pwAttempt = await requestJson(harness, '/api/auth/login', {
      method: 'POST',
      body: { email: 'oauth-user@example.com', password: '!oauth-only!' },
    });
    assert.equal(pwAttempt.status, 401);
  });

  it('completes GitHub OAuth 2.0 flow and links to existing email account', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://github.com/login/oauth/access_token') {
        return new Response(JSON.stringify({ access_token: 'mock-gh-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 987654, login: 'octocat', name: 'Octo Cat' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.github.com/user/emails') {
        return new Response(
          JSON.stringify([
            { email: 'secondary@example.com', primary: false, verified: true },
            { email: 'linked-user@example.com', primary: true, verified: true },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    harness = await createTestHarness({
      configOverrides: {
        githubClientId: 'test-gh-id',
        githubClientSecret: 'test-gh-secret',
      },
      oauthFetch: mockFetch,
    });

    // Sign up a normal account first with the same email
    const existing = await requestJson(harness, '/api/auth/signup', {
      method: 'POST',
      body: { name: 'Linked User', email: 'linked-user@example.com', password: 'password123' },
    });
    assert.equal(existing.status, 201);

    const startRes = await requestRaw(harness, '/api/auth/oauth/github');
    assert.equal(startRes.status, 302);
    const authUrl = new URL(String(startRes.headers.location));
    assert.equal(authUrl.origin, 'https://github.com');
    const state = authUrl.searchParams.get('state')!;
    const stateCookie = extractCookieValue(startRes.headers['set-cookie'], 'seatlock_oauth_state');

    const cbRes = await requestRaw(
      harness,
      `/api/auth/oauth/github/callback?code=gh-code&state=${encodeURIComponent(state)}`,
      {
        headers: { cookie: `seatlock_oauth_state=${encodeURIComponent(stateCookie)}` },
      },
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.location, '/');

    const sessionToken = extractCookieValue(cbRes.headers['set-cookie'], 'seatlock_token');
    const meRes = await requestJson(harness, '/api/auth/me', {
      headers: { cookie: `seatlock_token=${encodeURIComponent(sessionToken)}` },
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.user.id, existing.body.user.id);
  });
});
