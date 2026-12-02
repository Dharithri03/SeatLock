import type { DbClient } from './index';
import type { AuthService } from '../services/authService';
import type { BookingService } from '../services/bookingService';

export async function seedDemoDataIfEmpty(
  db: DbClient,
  authService: AuthService,
  bookingService: BookingService,
): Promise<void> {
  const countRow = await db.queryOne<{ cnt: number | string }>('SELECT COUNT(*) AS cnt FROM events');
  if (Number(countRow?.cnt ?? 0) > 0) {
    return;
  }

  let organizer = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [
    'organizer@seatlock.dev',
  ]);
  if (!organizer) {
    const created = await authService.signup({
      name: 'SeatLock Events',
      email: 'organizer@seatlock.dev',
      password: 'demo-organizer-password',
    });
    organizer = { id: created.user.id };
  }

  let demoGuest = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [
    'guest@seatlock.dev',
  ]);
  if (!demoGuest) {
    const createdGuest = await authService.signup({
      name: 'Demo Guest',
      email: 'guest@seatlock.dev',
      password: 'demo-guest-password',
    });
    demoGuest = { id: createdGuest.user.id };
  }

  await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Indie Vibes Concert',
    venue: 'Bangalore',
    startsAt: '2026-12-20T19:00:00.000Z',
    capacity: 342,
    description: 'High-energy live music festival night with limited floor & balcony passes.',
  });

  await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'React Mastery Workshop',
    venue: 'Online',
    startsAt: '2026-12-21T14:00:00.000Z',
    capacity: 48,
    description: 'Hands-on frontend architecture, performance, and concurrent UI patterns.',
  });

  const busEvent = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Hyderabad to Bangalore Premium Bus',
    venue: 'Bus',
    startsAt: '2026-12-22T22:00:00.000Z',
    capacity: 32,
    description: 'Overnight luxury sleeper coach with reserved window & aisle berths.',
  });

  // Confirm all 32 seats on the express bus so the showcase mirrors a sold-out rush event.
  const busHold = await bookingService.createHold({
    eventId: busEvent.id,
    userId: demoGuest.id,
    quantity: 32,
  });
  await bookingService.confirmHold({
    holdId: busHold.hold.id,
    userId: demoGuest.id,
    idempotencyKey: `seed-bus-confirm-${busEvent.id}`,
  });
}
