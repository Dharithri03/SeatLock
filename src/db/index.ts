import { PostgresDb } from './postgres';
import { SqliteDb } from './sqlite';
import type { DbClient } from './types';

export * from './types';

export function createDbClient(options: {
  databaseUrl: string | null;
  sqlitePath: string;
}): DbClient {
  if (options.databaseUrl) {
    return new PostgresDb(options.databaseUrl);
  }
  return new SqliteDb(options.sqlitePath);
}
