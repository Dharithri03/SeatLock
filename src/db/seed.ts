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

  const reserve = async (eventId: string, qty: number, confirm: boolean, keySuffix: string) => {
    const hold = await bookingService.createHold({
      eventId,
      userId: demoGuest!.id,
      quantity: qty,
    });
    if (confirm) {
      await bookingService.confirmHold({
        holdId: hold.hold.id,
        userId: demoGuest!.id,
        idempotencyKey: `seed-${eventId}-${keySuffix}`,
      });
    }
  };

  const comedy = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Stand-up Comedy Night',
    venue: 'Hyderabad',
    capacity: 60,
  });
  await reserve(comedy.id, 9, true, 'booked');

  const sunburn = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Sunburn Arena — Hyderabad',
    venue: 'Hyderabad',
    capacity: 800,
  });
  await reserve(sunburn.id, 512, true, 'booked');
  await reserve(sunburn.id, 37, false, 'held');

  const hackathon = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Campus Hackathon 2026',
    venue: 'Auditorium',
    capacity: 120,
  });
  await reserve(hackathon.id, 41, true, 'booked');
  await reserve(hackathon.id, 6, false, 'held');

  const bus = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Hyderabad -> Tirupati overnight bus',
    venue: 'Sleeper Coach',
    capacity: 40,
  });
  await reserve(bus.id, 35, true, 'booked');
  await reserve(bus.id, 2, false, 'held');

  const workshop = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Python Workshop — FastAPI basics',
    venue: 'Online',
    capacity: 30,
  });
  await reserve(workshop.id, 12, true, 'booked');
  await reserve(workshop.id, 4, false, 'held');

  const jazz = await bookingService.createEvent({
    organizerId: organizer.id,
    name: 'Friday Jazz Night',
    venue: 'Downtown Lounge',
    capacity: 5,
  });
  await reserve(jazz.id, 2, true, 'booked');
  await reserve(jazz.id, 3, false, 'held');
}
