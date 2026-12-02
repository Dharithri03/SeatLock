import { createApp } from './app';
import { loadConfig } from './config';
import { createDbClient } from './db';
import { seedDemoDataIfEmpty } from './db/seed';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = createDbClient({
    databaseUrl: config.databaseUrl,
    sqlitePath: config.sqlitePath,
  });

  await db.init();
  const { app, authService, bookingService, startSweeper, stopSweeper } = createApp({
    db,
    config,
  });
  await seedDemoDataIfEmpty(db, authService, bookingService);
  startSweeper();

  const server = app.listen(config.port, () => {
    console.log(
      `SeatLock server listening on http://localhost:${config.port} (db=${db.dialect}, holdTTL=${config.holdTtlSeconds}s)`,
    );
  });

  const shutdown = async () => {
    stopSweeper();
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
