import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { createAuthMiddleware } from './auth/middleware';
import type { AppConfig } from './config';
import type { DbClient } from './db';
import { AppError } from './errors';
import { createAuthRouter } from './routes/authRoutes';
import { createBookingRouter, createMyRouter } from './routes/bookingRoutes';
import { createEventRouter } from './routes/eventRoutes';
import { createHoldRouter } from './routes/holdRoutes';
import { AuthService } from './services/authService';
import { BookingService } from './services/bookingService';

export interface AppInstance {
  app: express.Express;
  authService: AuthService;
  bookingService: BookingService;
  startSweeper: () => void;
  stopSweeper: () => void;
}

export function createApp(options: {
  db: DbClient;
  config: AppConfig;
  now?: () => Date;
  oauthFetch?: typeof fetch;
}): AppInstance {
  const { db, config, now, oauthFetch } = options;
  const app = express();

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  const authService = new AuthService(db, config.authSecret);
  const bookingService = new BookingService(db, {
    holdTtlSeconds: config.holdTtlSeconds,
    now,
  });
  const authMiddleware = createAuthMiddleware(config.authSecret);

  app.get('/health', async (_req, res, next) => {
    try {
      await db.queryOne('SELECT 1 AS ok');
      res.status(200).json({
        ok: true,
        dialect: db.dialect,
        holdTtlSeconds: config.holdTtlSeconds,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/public/showcase', async (_req, res, next) => {
    try {
      const events = await bookingService.listEvents();
      const stats = events.reduce(
        (acc, ev) => {
          acc.totalSeats += ev.capacity;
          acc.booked += ev.confirmed_bookings;
          acc.onHold += ev.active_holds;
          acc.available += ev.available;
          return acc;
        },
        { totalSeats: 0, booked: 0, onHold: 0, available: 0 },
      );
      res.status(200).json({
        events,
        stats,
        holdTtlSeconds: bookingService.holdTtlSeconds,
      });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/auth', createAuthRouter(authService, authMiddleware, config, oauthFetch));
  app.use('/api/events', authMiddleware, createEventRouter(bookingService));
  app.use('/api/holds', authMiddleware, createHoldRouter(bookingService));
  app.use('/api/bookings', authMiddleware, createBookingRouter(bookingService));
  app.use('/api/my', authMiddleware, createMyRouter(bookingService));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found' } });
  });

  const publicDir = path.resolve(process.cwd(), 'public');
  app.use(express.static(publicDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
        },
      });
      return;
    }

    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body',
        },
      });
      return;
    }

    console.error('Unhandled error:', err);
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
      },
    });
  });

  let sweeperTimer: NodeJS.Timeout | null = null;
  let sweeping = false;

  const startSweeper = (): void => {
    if (sweeperTimer) return;
    sweeperTimer = setInterval(async () => {
      if (sweeping) return;
      sweeping = true;
      try {
        await bookingService.sweepAllExpiredHolds();
      } catch (err) {
        console.error('Background hold sweeper error:', err);
      } finally {
        sweeping = false;
      }
    }, config.sweeperIntervalMs);
    sweeperTimer.unref();
  };

  const stopSweeper = (): void => {
    if (sweeperTimer) {
      clearInterval(sweeperTimer);
      sweeperTimer = null;
    }
  };

  return { app, authService, bookingService, startSweeper, stopSweeper };
}
