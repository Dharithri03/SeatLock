import fs from 'node:fs';
import path from 'node:path';
import type { DbClient } from './types';

function splitSqlStatements(sql: string): string[] {
  const withoutLineComments = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  return withoutLineComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function runMigrations(
  db: DbClient,
  migrationsDir = path.resolve(process.cwd(), 'migrations'),
): Promise<string[]> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  if (!fs.existsSync(migrationsDir)) {
    return [];
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  const appliedRows = await db.query<{ version: string }>('SELECT version FROM schema_migrations');
  const applied = new Set(appliedRows.map((r) => r.version));

  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;

    const fullPath = path.join(migrationsDir, file);
    const sql = fs.readFileSync(fullPath, 'utf8');
    const statements = splitSqlStatements(sql);
    const appliedAt = new Date().toISOString();

    await db.withTransaction(async (tx) => {
      for (const stmt of statements) {
        await tx.execute(stmt);
      }
      await tx.execute('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
        file,
        appliedAt,
      ]);
    });

    newlyApplied.push(file);
  }

  return newlyApplied;
}
