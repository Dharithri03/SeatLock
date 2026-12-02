import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

export interface AppConfig {
  port: number;
  nodeEnv: string;
  authSecret: string;
  databaseUrl: string | null;
  sqlitePath: string;
  holdTtlSeconds: number;
  sweeperIntervalMs: number;
}

export function loadConfig(): AppConfig {
  const port = Number(process.env.PORT ?? 3000);
  const holdTtlSeconds = Number(process.env.HOLD_TTL_SECONDS ?? 120);
  const sweeperIntervalMs = Number(process.env.SWEEPER_INTERVAL_MS ?? 5000);
  const databaseUrl = process.env.DATABASE_URL?.trim() || null;
  const sqlitePath = path.resolve(
    process.env.SQLITE_PATH?.trim() || path.join(process.cwd(), 'data', 'seatlock.db'),
  );
  const authSecret =
    process.env.AUTH_SECRET?.trim() || 'dev-only-insecure-secret-change-in-production';

  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }
  if (!Number.isFinite(holdTtlSeconds) || holdTtlSeconds <= 0) {
    throw new Error(`Invalid HOLD_TTL_SECONDS: ${process.env.HOLD_TTL_SECONDS}`);
  }
  if (!Number.isFinite(sweeperIntervalMs) || sweeperIntervalMs <= 0) {
    throw new Error(`Invalid SWEEPER_INTERVAL_MS: ${process.env.SWEEPER_INTERVAL_MS}`);
  }

  return {
    port,
    nodeEnv: process.env.NODE_ENV?.trim() || 'development',
    authSecret,
    databaseUrl,
    sqlitePath,
    holdTtlSeconds,
    sweeperIntervalMs,
  };
}
