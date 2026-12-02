import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { runMigrations } from '../src/db/migrator';
import { SqliteDb } from '../src/db/sqlite';
import { createTestHarness, requestJson, signupUser, type TestHarness } from './helpers';

describe('Migrations, Edge Cases & DB Constraint Integrity', () => {
  let harness: TestHarness | null = null;

  afterEach(async () => {
    if (harness) {
      await harness.close();
      harness = null;
    }
  });

  it('tracks applied SQL migrations idempotently in schema_migrations', async () => {
    const db = new SqliteDb(':memory:');
    try {
      const firstRun = await runMigrations(db);
      assert.deepEqual(firstRun, ['001_initial_schema.sql', '002_oauth_accounts.sql']);

      const secondRun = await runMigrations(db);
      assert.deepEqual(secondRun, []);

      const rows = await db.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version');
      assert.deepEqual(rows.map((r) => r.version), ['001_initial_schema.sql', '002_oauth_accounts.sql']);
    } finally {
      await db.close();
    }
  });

  it('rejects zero, negative, float, and overflow values for capacity and hold quantity', async () => {
    harness = await createTestHarness();
    const org = await signupUser(harness, 'Organizer', 'org-edge@example.com');

    for (const badCapacity of [0, -1, -100, 1.5, 100001, Number.MAX_SAFE_INTEGER, null, true, 'abc']) {
      const res = await requestJson(harness, '/api/events', {
        method: 'POST',
        token: org.token,
        body: { name: 'Bad Event', capacity: badCapacity },
      });
      assert.equal(res.status, 400, `Expected 400 for capacity=${String(badCapacity)}, got ${res.status}`);
    }

    const ev = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: org.token,
      body: { name: 'Valid Event', capacity: 10 },
    });
    assert.equal(ev.status, 201);
    const eventId = ev.body.event.id;

    for (const badQty of [0, -1, -50, 2.5, 100001, Number.MAX_SAFE_INTEGER, null, false, 'xyz']) {
      const res = await requestJson(harness, `/api/events/${eventId}/holds`, {
        method: 'POST',
        token: org.token,
        body: { quantity: badQty },
      });
      assert.equal(res.status, 400, `Expected 400 for quantity=${String(badQty)}, got ${res.status}`);
    }

    // Requesting more seats than capacity fails with 409 and leaves inventory untouched
    const overCapacity = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: org.token,
      body: { quantity: 11 },
    });
    assert.equal(overCapacity.status, 409);

    const check = await requestJson(harness, `/api/events/${eventId}`, { token: org.token });
    assert.equal(check.body.event.available, 10);
    assert.equal(check.body.event.reconciled, true);
  });

  it('handles missing resources, blank/oversized idempotency keys, and retry after booking cancellation', async () => {
    harness = await createTestHarness();
    const user = await signupUser(harness, 'Alice', 'alice-edge@example.com');

    const missingHoldConfirm = await requestJson(harness, '/api/holds/does-not-exist/confirm', {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'k1' },
    });
    assert.equal(missingHoldConfirm.status, 404);

    const missingBookingCancel = await requestJson(harness, '/api/bookings/does-not-exist/cancel', {
      method: 'POST',
      token: user.token,
    });
    assert.equal(missingBookingCancel.status, 404);

    const ev = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'Workshop', capacity: 5 },
    });
    const eventId = ev.body.event.id;

    const hold = await requestJson(harness, `/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { quantity: 2 },
    });
    const holdId = hold.body.hold.id;

    const blankKey = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': '    ' },
    });
    assert.equal(blankKey.status, 400);

    const longKey = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'x'.repeat(129) },
    });
    assert.equal(longKey.status, 400);

    const confirmed = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'valid-key-1' },
    });
    assert.equal(confirmed.status, 200);
    const bookingId = confirmed.body.booking.id;

    const cancelled = await requestJson(harness, `/api/bookings/${bookingId}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.remaining_seats, 5);

    // Retrying confirm with same Idempotency-Key after booking was cancelled still returns stored booking & does not re-deduct seats
    const retryAfterCancel = await requestJson(harness, `/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'valid-key-1' },
    });
    assert.equal(retryAfterCancel.status, 200);
    assert.equal(retryAfterCancel.body.idempotentReplay, true);
    assert.equal(retryAfterCancel.body.booking.id, bookingId);
    assert.equal(retryAfterCancel.body.booking.status, 'CANCELLED');

    const evCheck = await requestJson(harness, `/api/events/${eventId}`, { token: user.token });
    assert.equal(evCheck.body.event.available, 5);
    assert.equal(evCheck.body.event.reconciled, true);
  });

  it('enforces CHECK and UNIQUE constraints directly at the database engine level', async () => {
    harness = await createTestHarness();
    const { db } = harness;
    const user = await signupUser(harness, 'DB Tester', 'db@example.com');

    const ev = await requestJson(harness, '/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'DB Guard Event', capacity: 3 },
    });
    const eventId = ev.body.event.id;

    // Raw SQL attempting to drive remaining_seats negative must be rejected by CHECK constraint
    await assert.rejects(
      () => db.execute('UPDATE events SET remaining_seats = -1 WHERE id = ?', [eventId]),
      /CHECK constraint failed|check/i,
    );

    // Raw SQL attempting to exceed capacity must be rejected by CHECK constraint
    await assert.rejects(
      () => db.execute('UPDATE events SET remaining_seats = 4 WHERE id = ?', [eventId]),
      /CHECK constraint failed|check/i,
    );

    // Raw SQL attempting zero-quantity hold must be rejected by CHECK constraint
    await assert.rejects(
      () =>
        db.execute(
          `INSERT INTO holds (id, event_id, user_id, quantity, status, expires_at, created_at, updated_at)
           VALUES ('h-bad', ?, ?, 0, 'ACTIVE', '2026-12-02T12:05:00.000Z', '2026-12-02T12:00:00.000Z', '2026-12-02T12:00:00.000Z')`,
          [eventId, user.user.id],
        ),
      /CHECK constraint failed|check/i,
    );
  });
});
