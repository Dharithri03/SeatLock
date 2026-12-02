import { Pool, type PoolClient } from 'pg';
import { SCHEMA_STATEMENTS } from './schema';
import type { DbClient, DbExecutor, EventRow } from './types';

/**
 * Converts `?` positional placeholders outside single-quoted SQL literals into `$1, $2, ...`.
 */
export function convertPlaceholders(sql: string): string {
  let out = '';
  let idx = 1;
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inSingleQuote = !inSingleQuote;
      }
    } else if (ch === '?' && !inSingleQuote) {
      out += `$${idx++}`;
    } else {
      out += ch;
    }
  }

  return out;
}

class PgTxExecutor implements DbExecutor {
  constructor(private readonly client: PoolClient) {}

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.client.query(convertPlaceholders(sql), params);
    return res.rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const res = await this.client.query(convertPlaceholders(sql), params);
    return (res.rows[0] as T | undefined) ?? null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
    const res = await this.client.query(convertPlaceholders(sql), params);
    return { rowCount: res.rowCount ?? 0 };
  }
}

export class PostgresDb implements DbClient {
  public readonly dialect = 'postgres' as const;
  private pool: Pool;

  constructor(connectionString: string) {
    const needsSsl =
      connectionString.includes('sslmode=require') ||
      connectionString.includes('neon.tech') ||
      connectionString.includes('supabase.co') ||
      connectionString.includes('render.com') ||
      process.env.PGSSL === 'true';

    this.pool = new Pool({
      connectionString,
      max: 20,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    });
  }

  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      for (const stmt of SCHEMA_STATEMENTS) {
        await client.query(stmt);
      }
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query(convertPlaceholders(sql), params);
    return res.rows as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const res = await this.pool.query(convertPlaceholders(sql), params);
    return (res.rows[0] as T | undefined) ?? null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
    const res = await this.pool.query(convertPlaceholders(sql), params);
    return { rowCount: res.rowCount ?? 0 };
  }

  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx = new PgTxExecutor(client);
      try {
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    } finally {
      client.release();
    }
  }

  async lockEvent(tx: DbExecutor, eventId: string): Promise<EventRow | null> {
    return tx.queryOne<EventRow>('SELECT * FROM events WHERE id = ? FOR UPDATE', [eventId]);
  }
}
