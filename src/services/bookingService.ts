import crypto from 'node:crypto';
import type { BookingRow, DbClient, DbExecutor, EventRow, HoldRow } from '../db';
import { AppError } from '../errors';

export interface EventSummary {
  id: string;
  organizer_id: string;
  organizer_name: string;
  name: string;
  description: string;
  venue: string;
  starts_at: string;
  capacity: number;
  remaining_seats: number;
  active_holds: number;
  confirmed_bookings: number;
  available: number;
  reconciled: boolean;
  created_at: string;
}

export interface HoldWithEvent extends HoldRow {
  event_name: string;
  event_venue: string;
  event_starts_at: string;
}

export interface BookingWithEvent extends BookingRow {
  event_name: string;
  event_venue: string;
  event_starts_at: string;
}

export interface ConfirmHoldResult {
  booking: BookingRow;
  hold: HoldRow;
  idempotentReplay: boolean;
}

export class BookingService {
  private readonly now: () => Date;
  public readonly holdTtlSeconds: number;

  constructor(
    private readonly db: DbClient,
    options: { holdTtlSeconds: number; now?: () => Date },
  ) {
    this.holdTtlSeconds = options.holdTtlSeconds;
    this.now = options.now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  /**
   * Transitions all overdue ACTIVE holds for a single event to EXPIRED and
   * returns their seats to events.remaining_seats.
   *
   * PRECONDITION: Caller MUST already hold the transaction lock on `events` for `eventId`
   * via `db.lockEvent(tx, eventId)` so expiry + seat restoration cannot race or double-credit.
   */
  private async expireHoldsForEventTx(
    tx: DbExecutor,
    eventId: string,
    nowIso: string,
  ): Promise<number> {
    const expiredRows = await tx.query<{ id: string; quantity: number }>(
      `SELECT id, quantity
       FROM holds
       WHERE event_id = ? AND status = 'ACTIVE' AND expires_at <= ?`,
      [eventId, nowIso],
    );

    if (expiredRows.length === 0) {
      return 0;
    }

    const totalReturned = expiredRows.reduce((sum, row) => sum + Number(row.quantity), 0);
    const updated = await tx.execute(
      `UPDATE holds
       SET status = 'EXPIRED', updated_at = ?
       WHERE event_id = ? AND status = 'ACTIVE' AND expires_at <= ?`,
      [nowIso, eventId, nowIso],
    );

    if (updated.rowCount !== expiredRows.length) {
      throw new Error(
        `Hold expiry mismatch for event ${eventId}: expected ${expiredRows.length}, updated ${updated.rowCount}`,
      );
    }

    await tx.execute(
      `UPDATE events
       SET remaining_seats = remaining_seats + ?
       WHERE id = ?`,
      [totalReturned, eventId],
    );

    return totalReturned;
  }

  /**
   * Sweeps all expired holds across all events, locking one event at a time
   * in a dedicated transaction to maintain consistent lock ordering.
   */
  async sweepAllExpiredHolds(): Promise<number> {
    const nowIso = this.nowIso();
    const rows = await this.db.query<{ event_id: string }>(
      `SELECT DISTINCT event_id
       FROM holds
       WHERE status = 'ACTIVE' AND expires_at <= ?`,
      [nowIso],
    );

    let totalExpiredSeats = 0;
    for (const { event_id: eventId } of rows) {
      const released = await this.db.withTransaction(async (tx) => {
        const ev = await this.db.lockEvent(tx, eventId);
        if (!ev) return 0;
        return this.expireHoldsForEventTx(tx, eventId, nowIso);
      });
      totalExpiredSeats += released;
    }

    return totalExpiredSeats;
  }

  async createEvent(input: {
    organizerId: string;
    name: string;
    description?: string;
    venue?: string;
    startsAt?: string;
    capacity: number;
  }): Promise<EventSummary> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const description = typeof input.description === 'string' ? input.description.trim() : '';
    const venue = typeof input.venue === 'string' ? input.venue.trim() : '';
    const capacity = input.capacity;

    if (name.length < 2 || name.length > 120) {
      throw AppError.badRequest('Event name must be between 2 and 120 characters', 'INVALID_NAME');
    }
    if (
      typeof capacity !== 'number' ||
      !Number.isFinite(capacity) ||
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      capacity > 100000
    ) {
      throw AppError.badRequest(
        'Capacity must be a whole number between 1 and 100,000',
        'INVALID_CAPACITY',
      );
    }

    let startsAtIso: string;
    if (input.startsAt && input.startsAt.trim().length > 0) {
      const parsed = new Date(input.startsAt);
      if (Number.isNaN(parsed.getTime())) {
        throw AppError.badRequest('Invalid startsAt date/time');
      }
      startsAtIso = parsed.toISOString();
    } else {
      startsAtIso = new Date(this.now().getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    }

    const id = crypto.randomUUID();
    const createdAt = this.nowIso();

    await this.db.execute(
      `INSERT INTO events (id, organizer_id, name, description, venue, starts_at, capacity, remaining_seats, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.organizerId, name, description, venue, startsAtIso, capacity, capacity, createdAt],
    );

    const summary = await this.getEvent(id);
    if (!summary) {
      throw new Error('Created event could not be loaded');
    }
    return summary;
  }

  private async buildEventSummary(
    executor: DbExecutor,
    row: EventRow & { organizer_name: string },
    nowIso: string,
  ): Promise<EventSummary> {
    const holdAgg = await executor.queryOne<{ total: number | string }>(
      `SELECT COALESCE(SUM(quantity), 0) AS total
       FROM holds
       WHERE event_id = ? AND status = 'ACTIVE' AND expires_at > ?`,
      [row.id, nowIso],
    );
    const bookingAgg = await executor.queryOne<{ total: number | string }>(
      `SELECT COALESCE(SUM(quantity), 0) AS total
       FROM bookings
       WHERE event_id = ? AND status = 'CONFIRMED'`,
      [row.id],
    );

    const capacity = Number(row.capacity);
    const remainingSeats = Number(row.remaining_seats);
    const activeHolds = Number(holdAgg?.total ?? 0);
    const confirmedBookings = Number(bookingAgg?.total ?? 0);
    const expectedAvailable = capacity - activeHolds - confirmedBookings;

    return {
      id: row.id,
      organizer_id: row.organizer_id,
      organizer_name: row.organizer_name,
      name: row.name,
      description: row.description,
      venue: row.venue,
      starts_at: row.starts_at,
      capacity,
      remaining_seats: remainingSeats,
      active_holds: activeHolds,
      confirmed_bookings: confirmedBookings,
      available: remainingSeats,
      reconciled: remainingSeats === expectedAvailable,
      created_at: row.created_at,
    };
  }

  async listEvents(): Promise<EventSummary[]> {
    await this.sweepAllExpiredHolds();
    const nowIso = this.nowIso();
    const rows = await this.db.query<EventRow & { organizer_name: string }>(
      `SELECT e.*, u.name AS organizer_name
       FROM events e
       JOIN users u ON u.id = e.organizer_id
       ORDER BY e.created_at DESC`,
    );

    const summaries: EventSummary[] = [];
    for (const row of rows) {
      summaries.push(await this.buildEventSummary(this.db, row, nowIso));
    }
    return summaries;
  }

  async getEvent(eventId: string): Promise<EventSummary | null> {
    const nowIso = this.nowIso();
    return this.db.withTransaction(async (tx) => {
      const locked = await this.db.lockEvent(tx, eventId);
      if (!locked) return null;

      await this.expireHoldsForEventTx(tx, eventId, nowIso);
      const row = await tx.queryOne<EventRow & { organizer_name: string }>(
        `SELECT e.*, u.name AS organizer_name
         FROM events e
         JOIN users u ON u.id = e.organizer_id
         WHERE e.id = ?`,
        [eventId],
      );
      if (!row) return null;
      return this.buildEventSummary(tx, row, nowIso);
    });
  }

  async createHold(input: {
    eventId: string;
    userId: string;
    quantity: number;
  }): Promise<{ hold: HoldRow; remaining_seats: number }> {
    const { eventId, userId, quantity } = input;
    if (
      typeof quantity !== 'number' ||
      !Number.isFinite(quantity) ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 100000
    ) {
      throw AppError.badRequest(
        'Quantity must be a whole number between 1 and 100,000',
        'INVALID_QUANTITY',
      );
    }

    const now = this.now();
    const nowIso = now.toISOString();
    const expiresAtIso = new Date(now.getTime() + this.holdTtlSeconds * 1000).toISOString();
    const holdId = crypto.randomUUID();

    return this.db.withTransaction(async (tx) => {
      // Lock the event row first so expiry + conditional decrement are atomic for this event.
      const event = await this.db.lockEvent(tx, eventId);
      if (!event) {
        throw AppError.notFound('Event not found', 'EVENT_NOT_FOUND');
      }

      // G2: Lazy expiry on write returns overdue hold seats before allocating new ones.
      await this.expireHoldsForEventTx(tx, eventId, nowIso);

      // G1: Database-enforced capacity check via conditional UPDATE + CHECK constraint.
      const updateResult = await tx.execute(
        `UPDATE events
         SET remaining_seats = remaining_seats - ?
         WHERE id = ? AND remaining_seats >= ?`,
        [quantity, eventId, quantity],
      );

      if (updateResult.rowCount === 0) {
        const latest = await tx.queryOne<{ remaining_seats: number }>(
          'SELECT remaining_seats FROM events WHERE id = ?',
          [eventId],
        );
        const available = Number(latest?.remaining_seats ?? 0);
        throw AppError.conflict(
          `Not enough seats available. Requested ${quantity}, available ${available}.`,
          'INSUFFICIENT_SEATS',
        );
      }

      await tx.execute(
        `INSERT INTO holds (id, event_id, user_id, quantity, status, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
        [holdId, eventId, userId, quantity, expiresAtIso, nowIso, nowIso],
      );

      const hold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [holdId]);
      const updatedEvent = await tx.queryOne<{ remaining_seats: number }>(
        'SELECT remaining_seats FROM events WHERE id = ?',
        [eventId],
      );
      if (!hold || !updatedEvent) {
        throw new Error('Failed to load created hold');
      }

      return {
        hold: { ...hold, quantity: Number(hold.quantity) },
        remaining_seats: Number(updatedEvent.remaining_seats),
      };
    });
  }

  async confirmHold(input: {
    holdId: string;
    userId: string;
    idempotencyKey: string;
  }): Promise<ConfirmHoldResult> {
    const holdId = input.holdId;
    const userId = input.userId;
    const idempotencyKey =
      typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';

    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw AppError.badRequest(
        'A non-empty Idempotency-Key header (or idempotencyKey field, max 128 chars) is required',
        'MISSING_IDEMPOTENCY_KEY',
      );
    }

    const nowIso = this.nowIso();

    return this.db.withTransaction(async (tx) => {
      const initialHold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [holdId]);
      if (!initialHold) {
        throw AppError.notFound('Hold not found', 'HOLD_NOT_FOUND');
      }

      // G4: Ownership enforced server-side before revealing state or applying idempotency.
      if (initialHold.user_id !== userId) {
        throw AppError.forbidden('You can only confirm your own holds', 'FORBIDDEN');
      }

      // Lock the event row to serialize concurrent confirms/expirations on this event.
      const event = await this.db.lockEvent(tx, initialHold.event_id);
      if (!event) {
        throw AppError.notFound('Event not found', 'EVENT_NOT_FOUND');
      }

      // G3: Idempotency check BEFORE expiry/status checks so retries after confirmation always return the stored booking.
      const existingBooking = await tx.queryOne<BookingRow>(
        'SELECT * FROM bookings WHERE user_id = ? AND idempotency_key = ?',
        [userId, idempotencyKey],
      );
      if (existingBooking) {
        if (existingBooking.hold_id !== holdId) {
          throw AppError.conflict(
            'This idempotency key was already used for a different hold',
            'IDEMPOTENCY_KEY_CONFLICT',
          );
        }
        const currentHold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [holdId]);
        return {
          booking: { ...existingBooking, quantity: Number(existingBooking.quantity) },
          hold: currentHold
            ? { ...currentHold, quantity: Number(currentHold.quantity) }
            : { ...initialHold, quantity: Number(initialHold.quantity) },
          idempotentReplay: true,
        };
      }

      // G2: Expire overdue holds before attempting to confirm.
      await this.expireHoldsForEventTx(tx, initialHold.event_id, nowIso);

      const hold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [holdId]);
      if (!hold) {
        throw AppError.notFound('Hold not found', 'HOLD_NOT_FOUND');
      }

      if (hold.status === 'CONFIRMED') {
        throw AppError.conflict(
          'Hold has already been confirmed with a different idempotency key',
          'HOLD_ALREADY_CONFIRMED',
        );
      }
      if (hold.status === 'EXPIRED') {
        throw AppError.gone(
          'Hold has expired and its seats were returned to inventory',
          'HOLD_EXPIRED',
        );
      }
      if (hold.status === 'CANCELLED') {
        throw AppError.conflict('Hold was cancelled and cannot be confirmed', 'HOLD_CANCELLED');
      }

      const holdUpdate = await tx.execute(
        `UPDATE holds
         SET status = 'CONFIRMED', updated_at = ?
         WHERE id = ? AND status = 'ACTIVE'`,
        [nowIso, holdId],
      );
      if (holdUpdate.rowCount !== 1) {
        throw AppError.conflict('Hold could not be confirmed', 'HOLD_STATE_CONFLICT');
      }

      const bookingId = crypto.randomUUID();
      await tx.execute(
        `INSERT INTO bookings (id, hold_id, event_id, user_id, quantity, status, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'CONFIRMED', ?, ?, ?)`,
        [
          bookingId,
          hold.id,
          hold.event_id,
          userId,
          Number(hold.quantity),
          idempotencyKey,
          nowIso,
          nowIso,
        ],
      );

      const booking = await tx.queryOne<BookingRow>('SELECT * FROM bookings WHERE id = ?', [
        bookingId,
      ]);
      const updatedHold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [holdId]);
      if (!booking || !updatedHold) {
        throw new Error('Failed to load created booking');
      }

      return {
        booking: { ...booking, quantity: Number(booking.quantity) },
        hold: { ...updatedHold, quantity: Number(updatedHold.quantity) },
        idempotentReplay: false,
      };
    });
  }

  async cancelHold(input: {
    holdId: string;
    userId: string;
  }): Promise<{ hold: HoldRow; remaining_seats: number }> {
    const nowIso = this.nowIso();

    return this.db.withTransaction(async (tx) => {
      const initialHold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [
        input.holdId,
      ]);
      if (!initialHold) {
        throw AppError.notFound('Hold not found', 'HOLD_NOT_FOUND');
      }

      // G4: Owners only.
      if (initialHold.user_id !== input.userId) {
        throw AppError.forbidden('You can only cancel your own holds', 'FORBIDDEN');
      }

      const event = await this.db.lockEvent(tx, initialHold.event_id);
      if (!event) {
        throw AppError.notFound('Event not found', 'EVENT_NOT_FOUND');
      }

      await this.expireHoldsForEventTx(tx, initialHold.event_id, nowIso);

      const hold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [input.holdId]);
      if (!hold) {
        throw AppError.notFound('Hold not found', 'HOLD_NOT_FOUND');
      }

      if (hold.status === 'CANCELLED') {
        throw AppError.conflict('Hold is already cancelled', 'HOLD_ALREADY_CANCELLED');
      }
      if (hold.status === 'EXPIRED') {
        throw AppError.gone('Hold has already expired', 'HOLD_EXPIRED');
      }
      if (hold.status === 'CONFIRMED') {
        throw AppError.conflict(
          'Hold is already confirmed; cancel the booking instead',
          'HOLD_ALREADY_CONFIRMED',
        );
      }

      const updated = await tx.execute(
        `UPDATE holds
         SET status = 'CANCELLED', updated_at = ?
         WHERE id = ? AND status = 'ACTIVE'`,
        [nowIso, hold.id],
      );
      if (updated.rowCount !== 1) {
        throw AppError.conflict('Hold could not be cancelled', 'HOLD_STATE_CONFLICT');
      }

      await tx.execute(
        `UPDATE events
         SET remaining_seats = remaining_seats + ?
         WHERE id = ?`,
        [Number(hold.quantity), hold.event_id],
      );

      const updatedHold = await tx.queryOne<HoldRow>('SELECT * FROM holds WHERE id = ?', [hold.id]);
      const updatedEvent = await tx.queryOne<{ remaining_seats: number }>(
        'SELECT remaining_seats FROM events WHERE id = ?',
        [hold.event_id],
      );
      if (!updatedHold || !updatedEvent) {
        throw new Error('Failed to load cancelled hold');
      }

      return {
        hold: { ...updatedHold, quantity: Number(updatedHold.quantity) },
        remaining_seats: Number(updatedEvent.remaining_seats),
      };
    });
  }

  async cancelBooking(input: {
    bookingId: string;
    userId: string;
  }): Promise<{ booking: BookingRow; remaining_seats: number }> {
    const nowIso = this.nowIso();

    return this.db.withTransaction(async (tx) => {
      const initialBooking = await tx.queryOne<BookingRow>('SELECT * FROM bookings WHERE id = ?', [
        input.bookingId,
      ]);
      if (!initialBooking) {
        throw AppError.notFound('Booking not found', 'BOOKING_NOT_FOUND');
      }

      // G4: Owners only.
      if (initialBooking.user_id !== input.userId) {
        throw AppError.forbidden('You can only cancel your own bookings', 'FORBIDDEN');
      }

      const event = await this.db.lockEvent(tx, initialBooking.event_id);
      if (!event) {
        throw AppError.notFound('Event not found', 'EVENT_NOT_FOUND');
      }

      const booking = await tx.queryOne<BookingRow>('SELECT * FROM bookings WHERE id = ?', [
        input.bookingId,
      ]);
      if (!booking) {
        throw AppError.notFound('Booking not found', 'BOOKING_NOT_FOUND');
      }

      if (booking.status === 'CANCELLED') {
        throw AppError.conflict('Booking is already cancelled', 'BOOKING_ALREADY_CANCELLED');
      }

      const updated = await tx.execute(
        `UPDATE bookings
         SET status = 'CANCELLED', updated_at = ?
         WHERE id = ? AND status = 'CONFIRMED'`,
        [nowIso, booking.id],
      );
      if (updated.rowCount !== 1) {
        throw AppError.conflict('Booking could not be cancelled', 'BOOKING_STATE_CONFLICT');
      }

      await tx.execute(
        `UPDATE events
         SET remaining_seats = remaining_seats + ?
         WHERE id = ?`,
        [Number(booking.quantity), booking.event_id],
      );

      const updatedBooking = await tx.queryOne<BookingRow>('SELECT * FROM bookings WHERE id = ?', [
        booking.id,
      ]);
      const updatedEvent = await tx.queryOne<{ remaining_seats: number }>(
        'SELECT remaining_seats FROM events WHERE id = ?',
        [booking.event_id],
      );
      if (!updatedBooking || !updatedEvent) {
        throw new Error('Failed to load cancelled booking');
      }

      return {
        booking: { ...updatedBooking, quantity: Number(updatedBooking.quantity) },
        remaining_seats: Number(updatedEvent.remaining_seats),
      };
    });
  }

  async listUserActivity(userId: string): Promise<{
    holds: HoldWithEvent[];
    bookings: BookingWithEvent[];
  }> {
    await this.sweepAllExpiredHolds();

    const holds = await this.db.query<HoldWithEvent>(
      `SELECT h.*, e.name AS event_name, e.venue AS event_venue, e.starts_at AS event_starts_at
       FROM holds h
       JOIN events e ON e.id = h.event_id
       WHERE h.user_id = ?
       ORDER BY h.created_at DESC`,
      [userId],
    );

    const bookings = await this.db.query<BookingWithEvent>(
      `SELECT b.*, e.name AS event_name, e.venue AS event_venue, e.starts_at AS event_starts_at
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       WHERE b.user_id = ?
       ORDER BY b.created_at DESC`,
      [userId],
    );

    return {
      holds: holds.map((h) => ({ ...h, quantity: Number(h.quantity) })),
      bookings: bookings.map((b) => ({ ...b, quantity: Number(b.quantity) })),
    };
  }
}
