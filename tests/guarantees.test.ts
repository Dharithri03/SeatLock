import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { convertPlaceholders } from '../src/db/postgres';
import { createTestHarness, requestJson, signupUser, type TestHarness } from './helpers';

describe('Postgres placeholder converter', () => {
  it('converts ? placeholders outside quoted literals to $1, $2, ...', () => {
    const sql =
      "SELECT * FROM holds WHERE event_id = ? AND status = 'ACTIVE?' AND expires_at <= ? AND note = 'it''s ok?'";
    const converted = convertPlaceholders(sql);
    assert.equal(
      converted,
      "SELECT * FROM holds WHERE event_id = $1 AND status = 'ACTIVE?' AND expires_at <= $2 AND note = 'it''s ok?'",
    );
  });
});

describe('Booking Guarantees G2, G3, G4, G5 & Auth', () => {
  let harness: TestHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.close();
      harness = null;
    }
  });

  it('enforces authentication and rejects unauthenticated requests', async () => {
    harness = await createTestHarness();
    const { baseUrl } = harness;

    const health = await requestJson(harness, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);

    const eventsRes = await requestJson(harness, '/api/events');
    assert.equal(eventsRes.status, 401);

    const signup = await signupUser(harness, 'Alice', 'alice@example.com');
    assert.equal(signup.user.email, 'alice@example.com');

    const dup = await requestJson(harness, '/api/auth/signup', {
      method: 'POST',
      body: { name: 'Alice 2', email: 'ALICE@example.com', password: 'password123' },
    });
    assert.equal(dup.status, 409);

    const badLogin = await requestJson(harness, '/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'wrong-password' },
    });
    assert.equal(badLogin.status, 401);

    const noNameSignup = await requestJson(harness, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'noname@example.com', password: 'password123' },
    });
    assert.equal(noNameSignup.status, 201);
    assert.equal(noNameSignup.body.user.name, 'noname');
    void baseUrl;
  });

  it('G2: expired holds automatically release seats back to inventory and cannot be confirmed', async () => {
    harness = await createTestHarness({ holdTtlSeconds: 120 });
    const { advanceTimeMs, appInstance } = harness;

    const org = await signupUser(harness, 'Organizer', 'org@example.com');
    const alice = await signupUser(harness, 'Alice', 'alice@example.com');
    const bob = await signupUser(harness, 'Bob', 'bob@example.com');

    const evRes = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: org.token,
      body: { name: 'Indie Night', capacity: 5 },
    });
    assert.equal(evRes.status, 201);
    const eventId = evRes.body.event.id;

    // Alice holds all 5 seats
    const holdRes = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: alice.token,
      body: { quantity: 5 },
    });
    assert.equal(holdRes.status, 201);
    assert.equal(holdRes.body.remaining_seats, 0);
    const holdId = holdRes.body.hold.id;

    // Bob cannot hold while Alice's hold is active
    const bobFail = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: bob.token,
      body: { quantity: 1 },
    });
    assert.equal(bobFail.status, 409);

    // Advance past 120s TTL
    advanceTimeMs(121_000);

    // Late confirm by Alice is rejected with 410 Gone, and seats are released
    const lateConfirm = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: alice.token,
      headers: { 'Idempotency-Key': 'late-key-1' },
    });
    assert.equal(lateConfirm.status, 410);

    // Bob can now claim all 5 seats
    const bobOk = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: bob.token,
      body: { quantity: 5 },
    });
    assert.equal(bobOk.status, 201);
    assert.equal(bobOk.body.remaining_seats, 0);

    // Sweeper works cleanly without double-crediting
    advanceTimeMs(121_000);
    const released = await appInstance.bookingService.sweepAllExpiredHolds();
    assert.equal(released, 5);
    const releasedAgain = await appInstance.bookingService.sweepAllExpiredHolds();
    assert.equal(releasedAgain, 0);

    const checkEv = await requestJson(harness, `/api/events/${eventId}`, {
      token: org.token,
    });
    assert.equal(checkEv.status, 200);
    assert.equal(checkEv.body.event.available, 5);
    assert.equal(checkEv.body.event.active_holds, 0);
    assert.equal(checkEv.body.event.confirmed_bookings, 0);
    assert.equal(checkEv.body.event.reconciled, true);
  });

  it('G3: confirm is strictly idempotent across retries and rejects mismatched key reuse', async () => {
    harness = await createTestHarness({ holdTtlSeconds: 120 });
    const { advanceTimeMs, db } = harness;

    const user = await signupUser(harness, 'Alice', 'alice@example.com');
    const ev = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'Jazz Club', capacity: 10 },
    });
    const eventId = ev.body.event.id;

    const h1 = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 3 },
    });
    const h2 = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 2 },
    });

    // Missing idempotency key -> 400
    const missingKey = await requestJson(harness, `/api/holds/${h1.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(missingKey.status, 400);

    // First confirm
    const c1 = await requestJson(harness, `/api/holds/${h1.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'idem-abc-123' },
    });
    assert.equal(c1.status, 200);
    assert.equal(c1.body.idempotentReplay, false);

    // Retry with exact same key
    const c2 = await requestJson(harness, `/api/holds/${h1.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'idem-abc-123' },
    });
    assert.equal(c2.status, 200);
    assert.equal(c2.body.idempotentReplay, true);
    assert.equal(c2.body.booking.id, c1.body.booking.id);

    // Even after original TTL passes, retrying the same confirm returns the stored booking
    advanceTimeMs(300_000);
    const c3 = await requestJson(harness, `/api/holds/${h1.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'idem-abc-123' },
    });
    assert.equal(c3.status, 200);
    assert.equal(c3.body.idempotentReplay, true);
    assert.equal(c3.body.booking.id, c1.body.booking.id);

    // Confirming the same hold with a DIFFERENT idempotency key fails cleanly
    const diffKey = await requestJson(harness, `/api/holds/${h1.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'idem-different' },
    });
    assert.equal(diffKey.status, 409);

    // Reusing idem-abc-123 on a DIFFERENT hold fails cleanly
    const reusedKey = await requestJson(harness, `/api/holds/${h2.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'idem-abc-123' },
    });
    assert.equal(reusedKey.status, 409);

    const countRow = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM bookings');
    assert.equal(Number(countRow?.cnt), 1);
  });

  it('G4: enforces server-side ownership on confirm, cancel hold, cancel booking, and my bookings', async () => {
    harness = await createTestHarness();
    const alice = await signupUser(harness, 'Alice', 'alice@example.com');
    const bob = await signupUser(harness, 'Bob', 'bob@example.com');

    const ev = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: alice.token,
      body: { name: 'Workshop', capacity: 8 },
    });
    const eventId = ev.body.event.id;

    const hold = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: alice.token,
      body: { quantity: 2 },
    });
    const holdId = hold.body.hold.id;

    // Bob cannot confirm Alice's hold
    const bobConfirm = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: bob.token,
      headers: { 'Idempotency-Key': 'bob-steal-1' },
    });
    assert.equal(bobConfirm.status, 403);

    // Bob cannot cancel Alice's hold
    const bobCancelHold = await requestJson(harness, `/api/holds/${holdId}/cancel`, {
      method: 'POST',
      token: bob.token,
    });
    assert.equal(bobCancelHold.status, 403);

    // Bob's My Bookings list is empty
    const bobMine = await requestJson(harness, '/api/my/bookings', { token: bob.token });
    assert.equal(bobMine.status, 200);
    assert.equal(bobMine.body.holds.length, 0);
    assert.equal(bobMine.body.bookings.length, 0);

    // Alice confirms her hold
    const aliceConfirm = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: alice.token,
      headers: { 'Idempotency-Key': 'alice-key-1' },
    });
    assert.equal(aliceConfirm.status, 200);
    const bookingId = aliceConfirm.body.booking.id;

    // Bob cannot cancel Alice's booking
    const bobCancelBooking = await requestJson(harness, `/api/bookings/${bookingId}/cancel`, {
      method: 'POST',
      token: bob.token,
    });
    assert.equal(bobCancelBooking.status, 403);

    // Event still shows 2 confirmed bookings and 6 available
    const evCheck = await requestJson(harness, `/api/events/${eventId}`, { token: alice.token });
    assert.equal(evCheck.body.event.confirmed_bookings, 2);
    assert.equal(evCheck.body.event.available, 6);
    assert.equal(evCheck.body.event.reconciled, true);
  });

  it('G5: books reconcile accurately across mixed holds, expiries, confirmations, and cancellations', async () => {
    harness = await createTestHarness({ holdTtlSeconds: 60 });
    const { advanceTimeMs } = harness;

    const user = await signupUser(harness, 'Alice', 'alice@example.com');
    const ev = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'Express Bus', capacity: 20 },
    });
    const eventId = ev.body.event.id;

    const assertReconciled = async (expected: {
      available: number;
      active_holds: number;
      confirmed_bookings: number;
    }) => {
      const res = await requestJson(harness!, `/api/events/${eventId}`, { token: user.token });
      assert.equal(res.status, 200);
      assert.equal(res.body.event.capacity, 20);
      assert.equal(res.body.event.available, expected.available);
      assert.equal(res.body.event.active_holds, expected.active_holds);
      assert.equal(res.body.event.confirmed_bookings, expected.confirmed_bookings);
      assert.equal(res.body.event.reconciled, true);
    };

    // Place 3 holds: 4, 6, 5 seats (total 15 held, 5 available)
    const h1 = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 4 },
    });
    const h2 = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 6 },
    });
    const h3 = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 5 },
    });
    await assertReconciled({ available: 5, active_holds: 15, confirmed_bookings: 0 });

    // Confirm h1 (4 seats)
    const b1 = await requestJson(harness, `/api/holds/${h1.body.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'k-h1' },
    });
    assert.equal(b1.status, 200);
    await assertReconciled({ available: 5, active_holds: 11, confirmed_bookings: 4 });

    // Cancel h2 (6 seats) -> cannot cancel twice
    const cancelH2 = await requestJson(harness, `/api/holds/${h2.body.hold.id}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(cancelH2.status, 200);
    const cancelH2Again = await requestJson(harness, `/api/holds/${h2.body.hold.id}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(cancelH2Again.status, 409);
    await assertReconciled({ available: 11, active_holds: 5, confirmed_bookings: 4 });

    // Let h3 (5 seats) expire
    advanceTimeMs(65_000);
    await assertReconciled({ available: 16, active_holds: 0, confirmed_bookings: 4 });

    // Cancel b1 (4 seats) -> cannot cancel twice
    const cancelB1 = await requestJson(harness, `/api/bookings/${b1.body.booking.id}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(cancelB1.status, 200);
    const cancelB1Again = await requestJson(harness, `/api/bookings/${b1.body.booking.id}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(cancelB1Again.status, 409);
    await assertReconciled({ available: 20, active_holds: 0, confirmed_bookings: 0 });
  });
});
