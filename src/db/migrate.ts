import { loadConfig } from '../config';
import { createDbClient } from './index';
import { runMigrations } from './migrator';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = createDbClient({
    databaseUrl: config.databaseUrl,
    sqlitePath: config.sqlitePath,
  });

  try {
    const applied = await runMigrations(db);
    if (applied.length === 0) {
      console.log(`Database (${db.dialect}) is up to date. No pending migrations.`);
    } else {
      console.log(`Applied ${applied.length} migration(s) to ${db.dialect}: ${applied.join(', ')}`);
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
