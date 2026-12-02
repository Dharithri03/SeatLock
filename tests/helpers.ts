import http from 'node:http';
import { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { createApp, type AppInstance } from '../src/app';
import type { AppConfig } from '../src/config';
import { SqliteDb } from '../src/db/sqlite';

export interface TestHarness {
  db: SqliteDb;
  appInstance: AppInstance;
  baseUrl: string;
  advanceTimeMs: (ms: number) => void;
  close: () => Promise<void>;
}

export async function createTestHarness(options?: {
  holdTtlSeconds?: number;
  configOverrides?: Partial<AppConfig>;
  oauthFetch?: typeof fetch;
}): Promise<TestHarness> {
  let currentMs = Date.UTC(2026, 11, 2, 12, 0, 0);
  const now = () => new Date(currentMs);

  const db = new SqliteDb(':memory:');
  await db.init();

  const config: AppConfig = {
    port: 0,
    nodeEnv: 'test',
    authSecret: 'test-secret-key-for-seatlock-tests',
    databaseUrl: null,
    sqlitePath: ':memory:',
    holdTtlSeconds: options?.holdTtlSeconds ?? 120,
    sweeperIntervalMs: 60000,
    appBaseUrl: 'http://in-process.test',
    googleClientId: null,
    googleClientSecret: null,
    githubClientId: null,
    githubClientSecret: null,
    ...(options?.configOverrides ?? {}),
  };

  const appInstance = createApp({ db, config, now, oauthFetch: options?.oauthFetch });

  return {
    db,
    appInstance,
    baseUrl: 'http://in-process.test',
    advanceTimeMs: (ms: number) => {
      currentMs += ms;
    },
    close: async () => {
      appInstance.stopSweeper();
      await db.close();
    },
  };
}

export async function requestRaw(
  harness: TestHarness,
  path: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{ status: number; headers: http.OutgoingHttpHeaders; bodyText: string }> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(Buffer.byteLength(payload));
  }

  const socket = new Socket();
  const req = new http.IncomingMessage(socket);
  req.method = options.method ?? 'GET';
  req.url = path;
  req.headers = headers;

  const chunks: Buffer[] = [];
  const outStream = new PassThrough();
  outStream.on('data', (chunk: Buffer) => chunks.push(chunk));

  const res = new http.ServerResponse(req);
  res.assignSocket(outStream as unknown as Socket);

  const responsePromise = new Promise<{
    status: number;
    headers: http.OutgoingHttpHeaders;
    bodyText: string;
  }>((resolve) => {
    res.on('finish', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const headerEnd = raw.indexOf('\r\n\r\n');
      const bodyText = headerEnd >= 0 ? raw.slice(headerEnd + 4) : raw;
      resolve({ status: res.statusCode, headers: res.getHeaders(), bodyText });
    });
  });

  harness.appInstance.app(req, res);

  if (payload !== undefined) {
    req.push(payload);
  }
  req.push(null);

  return responsePromise;
}

export async function requestJson<T = any>(
  harnessOrBaseUrl: TestHarness | string,
  path: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{ status: number; body: T }> {
  if (typeof harnessOrBaseUrl === 'string') {
    throw new Error('Pass TestHarness to requestJson');
  }
  const { status, bodyText } = await requestRaw(harnessOrBaseUrl, path, options);
  const parsed = bodyText ? (JSON.parse(bodyText) as T) : ({} as T);
  return { status, body: parsed };
}

export async function signupUser(
  harness: TestHarness,
  name: string,
  email: string,
  password = 'password123',
): Promise<{ user: { id: string; name: string; email: string }; token: string }> {
  const res = await requestJson<{ user: { id: string; name: string; email: string }; token: string }>(
    harness,
    '/api/auth/signup',
    {
      method: 'POST',
      body: { name, email, password },
    },
  );
  if (res.status !== 201) {
    throw new Error(`Signup failed (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return res.body;
}
