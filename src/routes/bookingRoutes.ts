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

export function createBookingRouter(bookingService: BookingService): Router {
  const router = Router();

  router.post(
    '/:id/cancel',
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();

      const result = await bookingService.cancelBooking({
        bookingId: String(req.params.id),
        userId,
      });

      res.status(200).json(result);
    }),
  );

  return router;
}

export function createMyRouter(bookingService: BookingService): Router {
  const router = Router();

  router.get(
    '/bookings',
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();

      const activity = await bookingService.listUserActivity(userId);
      res.status(200).json({
        ...activity,
        serverTime: new Date().toISOString(),
      });
    }),
  );

  return router;
}
