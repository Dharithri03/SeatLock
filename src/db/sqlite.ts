import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { SCHEMA_STATEMENTS } from './schema';
import type { DbClient, DbExecutor, EventRow } from './types';

function toSqliteParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'string' || typeof p === 'number' || typeof p === 'bigint') {
      return p;
    }
    if (p instanceof Uint8Array) {
      return p;
    }
    if (typeof p === 'boolean') {
      return p ? 1 : 0;
    }
    return String(p);
  });
}

export class SqliteDb implements DbClient {
  public readonly dialect = 'sqlite' as const;
  private db: DatabaseSync;
  private txTail: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  async init(): Promise<void> {
    for (const stmt of SCHEMA_STATEMENTS) {
      this.db.exec(stmt);
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...toSqliteParams(params)) as T[];
  }

  async queryOne<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...toSqliteParams(params)) as T | undefined;
    return row ?? null;
  }

  async execute(sql: string, params: unknown[] = []): Promise<{ rowCount: number }> {
    const stmt = this.db.prepare(sql);
    const info = stmt.run(...toSqliteParams(params));
    return { rowCount: Number(info.changes) };
  }

  /**
   * Serializes write transactions on the single DatabaseSync handle while
   * using BEGIN IMMEDIATE so SQLite acquires a write lock up-front.
   */
  async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.txTail;
    this.txTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await prev;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const txExecutor: DbExecutor = {
        query: (sql, params) => this.query(sql, params),
        queryOne: (sql, params) => this.queryOne(sql, params),
        execute: (sql, params) => this.execute(sql, params),
      };
      try {
        const result = await fn(txExecutor);
        this.db.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if transaction already rolled back
        }
        throw err;
      }
    } finally {
      release();
    }
  }

  async lockEvent(tx: DbExecutor, eventId: string): Promise<EventRow | null> {
    // SQLite BEGIN IMMEDIATE already holds the database-level write lock.
    return tx.queryOne<EventRow>('SELECT * FROM events WHERE id = ?', [eventId]);
  }
}
