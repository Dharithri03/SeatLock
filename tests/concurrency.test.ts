import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createTestHarness, requestJson, signupUser, type TestHarness } from './helpers';

describe('Concurrency Guarantees G1 & G3 under parallel HTTP load', () => {
  let harness: TestHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.close();
      harness = null;
    }
  });

  it('G1: never oversells when 35 users concurrently claim 1 seat on a 10-seat event', async () => {
    harness = await createTestHarness();
    const { db } = harness;

    const org = await signupUser(harness, 'Org', 'org@example.com');
    const evRes = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: org.token,
      body: { name: 'Sold Out Stadium', capacity: 10 },
    });
    const eventId = evRes.body.event.id;

    const users = await Promise.all(
      Array.from({ length: 35 }, (_, i) =>
        signupUser(harness!, `User ${i}`, `user${i}@example.com`),
      ),
    );

    const results = await Promise.all(
      users.map((u) =>
        requestJson(harness!, `/api/events/${eventId}/holds`, {
          method: 'POST',
          token: u.token,
          body: { quantity: 1 },
        }),
      ),
    );

    const successes = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    const serverErrors = results.filter((r) => r.status >= 500);

    assert.equal(serverErrors.length, 0);
    assert.equal(successes.length, 10);
    assert.equal(conflicts.length, 25);

    const evCheck = await requestJson(harness, `/api/events/${eventId}`, { token: org.token });
    assert.equal(evCheck.body.event.available, 0);
    assert.equal(evCheck.body.event.active_holds, 10);
    assert.equal(evCheck.body.event.reconciled, true);

    const holdCount = await db.queryOne<{ total: number }>(
      "SELECT COALESCE(SUM(quantity), 0) AS total FROM holds WHERE event_id = ? AND status = 'ACTIVE'",
      [eventId],
    );
    assert.equal(Number(holdCount?.total), 10);
  });

  it('G1: never oversells when concurrent multi-seat holds (2 or 3 seats) race for capacity 7', async () => {
    harness = await createTestHarness();
    const org = await signupUser(harness, 'Org', 'org2@example.com');
    const evRes = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: org.token,
      body: { name: 'Tiny Workshop', capacity: 7 },
    });
    const eventId = evRes.body.event.id;

    const users = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        signupUser(harness!, `Racer ${i}`, `racer${i}@example.com`),
      ),
    );

    const results = await Promise.all(
      users.map((u, idx) =>
        requestJson(harness!, `/api/events/${eventId}/holds`, {
          method: 'POST',
          token: u.token,
          body: { quantity: idx % 2 === 0 ? 3 : 2 },
        }),
      ),
    );

    const serverErrors = results.filter((r) => r.status >= 500);
    assert.equal(serverErrors.length, 0);

    const seatsClaimed = results
      .filter((r) => r.status === 201)
      .reduce((sum, r) => sum + r.body.hold.quantity, 0);

    assert.ok(seatsClaimed <= 7, `Expected <= 7 seats claimed, got ${seatsClaimed}`);

    const evCheck = await requestJson(harness, `/api/events/${eventId}`, { token: org.token });
    assert.equal(evCheck.body.event.active_holds, seatsClaimed);
    assert.equal(evCheck.body.event.available, 7 - seatsClaimed);
    assert.equal(evCheck.body.event.reconciled, true);
  });

  it('G3: 15 concurrent confirm requests with the same Idempotency-Key create exactly 1 booking', async () => {
    harness = await createTestHarness();
    const { db } = harness;

    const user = await signupUser(harness, 'Alice', 'alice-conc@example.com');
    const evRes = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'Concert', capacity: 10 },
    });
    const eventId = evRes.body.event.id;

    const holdRes = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 4 },
    });
    const holdId = holdRes.body.hold.id;

    const confirmResponses = await Promise.all(
      Array.from({ length: 15 }, () =>
        requestJson(harness!, `/api/holds/${holdId}/confirm`, {
          method: 'POST',
          token: user.token,
          headers: { 'Idempotency-Key': 'parallel-retry-key-999' },
        }),
      ),
    );

    assert.ok(confirmResponses.every((r) => r.status === 200));
    const bookingIds = new Set(confirmResponses.map((r) => r.body.booking.id));
    assert.equal(bookingIds.size, 1);

    const dbCount = await db.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM bookings WHERE hold_id = ?',
      [holdId],
    );
    assert.equal(Number(dbCount?.cnt), 1);

    const evCheck = await requestJson(harness, `/api/events/${eventId}`, { token: user.token });
    assert.equal(evCheck.body.event.available, 6);
    assert.equal(evCheck.body.event.active_holds, 0);
    assert.equal(evCheck.body.event.confirmed_bookings, 4);
    assert.equal(evCheck.body.event.reconciled, true);
  });

  it('G1+G5: concurrent confirm and cancel on the same hold leaves books reconciled', async () => {
    harness = await createTestHarness();
    const user = await signupUser(harness, 'Alice', 'alice-race@example.com');
    const evRes = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'Race Event', capacity: 10 },
    });
    const eventId = evRes.body.event.id;

    const holdRes = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 5 },
    });
    const holdId = holdRes.body.hold.id;

    const [confirmRes, cancelRes] = await Promise.all([
      requestJson(harness, `/api/holds/${holdId}/confirm`, {
        method: 'POST',
        token: user.token,
        headers: { 'Idempotency-Key': 'race-confirm-key' },
      }),
      requestJson(harness, `/api/holds/${holdId}/cancel`, {
        method: 'POST',
        token: user.token,
      }),
    ]);

    const statuses = [confirmRes.status, cancelRes.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const evCheck = await requestJson(harness, `/api/events/${eventId}`, { token: user.token });
    assert.equal(evCheck.body.event.reconciled, true);
    if (confirmRes.status === 200) {
      assert.equal(evCheck.body.event.confirmed_bookings, 5);
      assert.equal(evCheck.body.event.available, 5);
    } else {
      assert.equal(evCheck.body.event.confirmed_bookings, 0);
      assert.equal(evCheck.body.event.available, 10);
    }
  });
});
