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

export function createEventRouter(bookingService: BookingService): Router {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const events = await bookingService.listEvents();
      res.status(200).json({
        events,
        holdTtlSeconds: bookingService.holdTtlSeconds,
        serverTime: new Date().toISOString(),
      });
    }),
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const organizerId = req.user?.id;
      if (!organizerId) throw AppError.unauthorized();

      const { name, description, venue, startsAt, capacity } = req.body ?? {};
      const parsedCapacity =
        typeof capacity === 'string' && capacity.trim() !== '' ? Number(capacity) : capacity;

      const event = await bookingService.createEvent({
        organizerId,
        name,
        description,
        venue,
        startsAt,
        capacity: parsedCapacity,
      });

      res.status(201).json({ event });
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const event = await bookingService.getEvent(String(req.params.id));
      if (!event) throw AppError.notFound('Event not found', 'EVENT_NOT_FOUND');
      res.status(200).json({ event, holdTtlSeconds: bookingService.holdTtlSeconds });
    }),
  );

  router.post(
    '/:id/holds',
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();

      const rawQty = req.body?.quantity;
      const quantity = typeof rawQty === 'string' && rawQty.trim() !== '' ? Number(rawQty) : rawQty;

      const result = await bookingService.createHold({
        eventId: String(req.params.id),
        userId,
        quantity,
      });

      res.status(201).json(result);
    }),
  );

  return router;
}
