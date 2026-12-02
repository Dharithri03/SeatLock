import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { AUTH_COOKIE_NAME, parseCookieHeader } from '../auth/middleware';
import type { AppConfig } from '../config';
import { AppError } from '../errors';
import type { AuthService, OAuthProvider } from '../services/authService';

const OAUTH_STATE_COOKIE = 'seatlock_oauth_state';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

function getBaseUrl(req: Request, config: AppConfig): string {
  if (config.appBaseUrl) return config.appBaseUrl;
  const host = req.get('host') || `localhost:${config.port}`;
  return `${req.protocol}://${host}`;
}

function signStateValue(rawState: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(rawState).digest('hex');
  return `${rawState}.${sig}`;
}

function verifyStateCookie(cookieVal: string | undefined, queryState: string, secret: string): boolean {
  if (!cookieVal || !queryState) return false;
  const dot = cookieVal.indexOf('.');
  if (dot <= 0) return false;
  const rawState = cookieVal.slice(0, dot);
  const expected = signStateValue(rawState, secret);
  const a = Buffer.from(cookieVal);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  const qBuf = Buffer.from(queryState);
  const rBuf = Buffer.from(rawState);
  return qBuf.length === rBuf.length && crypto.timingSafeEqual(qBuf, rBuf);
}

export function createAuthRouter(
  authService: AuthService,
  authMiddleware: ReturnType<typeof import('../auth/middleware').createAuthMiddleware>,
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
): Router {
  const router = Router();
  const isProd = config.nodeEnv === 'production';

  const setAuthCookie = (res: Response, token: string): void => {
    res.cookie(AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  };

  const getProviderConfig = (provider: OAuthProvider) => {
    if (provider === 'google') {
      return {
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
      };
    }
    return {
      clientId: config.githubClientId,
      clientSecret: config.githubClientSecret,
    };
  };

  router.get('/providers', (_req, res) => {
    res.status(200).json({
      google: Boolean(config.googleClientId && config.googleClientSecret),
      github: Boolean(config.githubClientId && config.githubClientSecret),
    });
  });

  router.post(
    '/signup',
    asyncHandler(async (req, res) => {
      const { name, email, password } = req.body ?? {};
      const result = await authService.signup({ name, email, password });
      setAuthCookie(res, result.token);
      res.status(201).json(result);
    }),
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const { email, password } = req.body ?? {};
      const result = await authService.login({ email, password });
      setAuthCookie(res, result.token);
      res.status(200).json(result);
    }),
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    res.status(200).json({ ok: true });
  });

  router.get(
    '/me',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();
      const user = await authService.getUserById(userId);
      if (!user) throw AppError.unauthorized('User account no longer exists');
      res.status(200).json({ user });
    }),
  );

  router.get('/oauth/:provider', (req, res) => {
    const provider = String(req.params.provider) as OAuthProvider;
    if (provider !== 'google' && provider !== 'github') {
      res.redirect('/login?oauth_error=unsupported_provider');
      return;
    }

    const creds = getProviderConfig(provider);
    if (!creds.clientId || !creds.clientSecret) {
      res.redirect(`/login?oauth_error=not_configured&provider=${provider}`);
      return;
    }

    const baseUrl = getBaseUrl(req, config);
    const redirectUri = `${baseUrl}/api/auth/oauth/${provider}/callback`;
    const state = crypto.randomBytes(24).toString('hex');

    res.cookie(OAUTH_STATE_COOKIE, signStateValue(state, config.authSecret), {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/api/auth/oauth',
      maxAge: 10 * 60 * 1000,
    });

    if (provider === 'google') {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.searchParams.set('client_id', creds.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', 'openid email profile');
      url.searchParams.set('state', state);
      url.searchParams.set('prompt', 'select_account');
      res.redirect(url.toString());
      return;
    }

    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', creds.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'read:user user:email');
    url.searchParams.set('state', state);
    res.redirect(url.toString());
  });

  router.get(
    '/oauth/:provider/callback',
    asyncHandler(async (req, res) => {
      const provider = String(req.params.provider) as OAuthProvider;
      if (provider !== 'google' && provider !== 'github') {
        res.redirect('/login?oauth_error=unsupported_provider');
        return;
      }

      const creds = getProviderConfig(provider);
      if (!creds.clientId || !creds.clientSecret) {
        res.redirect(`/login?oauth_error=not_configured&provider=${provider}`);
        return;
      }

      if (typeof req.query.error === 'string' && req.query.error) {
        res.redirect(`/login?oauth_error=${encodeURIComponent(req.query.error)}&provider=${provider}`);
        return;
      }

      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const queryState = typeof req.query.state === 'string' ? req.query.state : '';
      const cookies = parseCookieHeader(req.headers.cookie);
      const stateValid = verifyStateCookie(
        cookies[OAUTH_STATE_COOKIE],
        queryState,
        config.authSecret,
      );
      res.clearCookie(OAUTH_STATE_COOKIE, { path: '/api/auth/oauth' });

      if (!code || !stateValid) {
        res.redirect(`/login?oauth_error=invalid_state&provider=${provider}`);
        return;
      }

      const baseUrl = getBaseUrl(req, config);
      const redirectUri = `${baseUrl}/api/auth/oauth/${provider}/callback`;

      let profile: { providerUserId: string; email: string; name: string };

      if (provider === 'google') {
        const tokenResp = await fetchImpl('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });
        const tokenData = (await tokenResp.json()) as { access_token?: string };
        if (!tokenResp.ok || !tokenData.access_token) {
          res.redirect('/login?oauth_error=token_exchange_failed&provider=google');
          return;
        }

        const userResp = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        const userInfo = (await userResp.json()) as {
          sub?: string;
          email?: string;
          email_verified?: boolean;
          name?: string;
        };
        if (!userResp.ok || !userInfo.sub || !userInfo.email || userInfo.email_verified === false) {
          res.redirect('/login?oauth_error=unverified_email&provider=google');
          return;
        }
        profile = {
          providerUserId: userInfo.sub,
          email: userInfo.email,
          name: userInfo.name || userInfo.email.split('@')[0],
        };
      } else {
        const tokenResp = await fetchImpl('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            code,
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
            redirect_uri: redirectUri,
          }),
        });
        const tokenData = (await tokenResp.json()) as { access_token?: string };
        if (!tokenResp.ok || !tokenData.access_token) {
          res.redirect('/login?oauth_error=token_exchange_failed&provider=github');
          return;
        }

        const ghHeaders = {
          Authorization: `Bearer ${tokenData.access_token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'SeatSync-App',
        };
        const userResp = await fetchImpl('https://api.github.com/user', { headers: ghHeaders });
        const ghUser = (await userResp.json()) as {
          id?: number | string;
          login?: string;
          name?: string | null;
          email?: string | null;
        };
        if (!userResp.ok || !ghUser.id) {
          res.redirect('/login?oauth_error=userinfo_failed&provider=github');
          return;
        }

        let verifiedEmail = '';
        const emailsResp = await fetchImpl('https://api.github.com/user/emails', {
          headers: ghHeaders,
        });
        if (emailsResp.ok) {
          const emails = (await emailsResp.json()) as Array<{
            email: string;
            primary: boolean;
            verified: boolean;
          }>;
          const primaryVerified =
            emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
          if (primaryVerified) {
            verifiedEmail = primaryVerified.email;
          }
        }
        if (!verifiedEmail && ghUser.email) {
          verifiedEmail = ghUser.email;
        }
        if (!verifiedEmail) {
          res.redirect('/login?oauth_error=unverified_email&provider=github');
          return;
        }

        profile = {
          providerUserId: String(ghUser.id),
          email: verifiedEmail,
          name: ghUser.name || ghUser.login || verifiedEmail.split('@')[0],
        };
      }

      const { token } = await authService.loginOrCreateOAuthUser({
        provider,
        ...profile,
      });
      setAuthCookie(res, token);
      res.redirect('/');
    }),
  );

  return router;
}
