import { Router, type NextFunction, type Request, type Response } from 'express';
import { AppError } from '../errors';
import type { BookingService } from '../services/bookingService';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

export function createHoldRouter(bookingService: BookingService): Router {
  const router = Router();

  router.post(
    '/:id/confirm',
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();

      const headerKey = req.get('Idempotency-Key');
      const bodyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : '';
      const idempotencyKey = (headerKey ?? bodyKey).trim();

      const result = await bookingService.confirmHold({
        holdId: String(req.params.id),
        userId,
        idempotencyKey,
      });

      res.status(200).json(result);
    }),
  );

  router.post(
    '/:id/cancel',
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();

      const result = await bookingService.cancelHold({
        holdId: String(req.params.id),
        userId,
      });

      res.status(200).json(result);
    }),
  );

  return router;
}
