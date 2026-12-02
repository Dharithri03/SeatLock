# PROMPTS.md — AI Collaboration Log & Corrections

This log documents key design prompts, edge cases where the AI's initial approach had subtle bugs or gaps, and the fixes applied and verified.

---

## 1. Avoiding Application-Level Race Conditions on Seat Capacity (G1)

- **Initial tendency:** A naive implementation checks `if (event.remaining_seats < quantity) throw Conflict` in TypeScript after `SELECT remaining_seats FROM events`, and then runs `UPDATE events SET remaining_seats = remaining_seats - ?`.
- **Why that fails under load:** Two concurrent requests can both read `remaining_seats = 1` before either updates it, and both pass the JavaScript `if` check — overselling the event.
- **Fix applied:**
  1. Acquire an exclusive row lock on the `events` row first inside the DB transaction (`SELECT * FROM events WHERE id = ? FOR UPDATE` on PostgreSQL; `BEGIN IMMEDIATE` on SQLite).
  2. Perform the capacity check *inside* the SQL `UPDATE` predicate (`UPDATE events SET remaining_seats = remaining_seats - ? WHERE id = ? AND remaining_seats >= ?`) and enforce `CHECK (remaining_seats >= 0 AND remaining_seats <= capacity)` at the table level.
  3. Verified with 35 concurrent HTTP hold requests against a 10-seat event in `tests/concurrency.test.ts` (exactly 10 succeed, 25 receive `409`).

---

## 2. Lock Ordering & Double-Credit Prevention Between Sweeper, Lazy Expiry, and Confirm (G2 & G5)

- **Issue caught:** If a background sweeper and a user's `createHold` or `confirmHold` request run concurrently while a hold expires, two hazards exist:
  1. Both transactions find the expired `ACTIVE` hold and both add `hold.quantity` back to `events.remaining_seats` (phantom seats created out of thin air, breaking G5).
  2. One transaction locks `holds` then `events`, while another locks `events` then `holds`, causing deadlocks in PostgreSQL.
- **Fix applied:**
  - Enforced a strict global **lock-ordering rule**: every transaction that reads or mutates seat inventory (`createHold`, `confirmHold`, `cancelHold`, `cancelBooking`, `getEvent`, `sweepAllExpiredHolds`) acquires the lock on `events` (`lockEvent(tx, eventId)`) *before* querying or updating `holds` or `bookings`.
  - In `expireHoldsForEventTx`, we assert `updated.rowCount === expiredRows.length` before adding `totalReturned` to `events.remaining_seats`.

---

## 3. Idempotent Confirm Retry Ordering Across Hold Expiration (G3)

- **Subtle bug caught during design:** If `confirmHold` runs `expireHoldsForEventTx` and rejects `hold.status !== 'ACTIVE'` *before* checking `(user_id, idempotency_key)` in `bookings`, then a client whose confirmation succeeded at `t = 115s` (but whose HTTP response dropped) would get `409` or `410` instead of the stored booking when retrying at `t = 125s` after the hold's TTL window passed.
- **Fix applied:**
  - In `src/services/bookingService.ts` (`confirmHold`), ownership (`hold.user_id === userId`) is checked first (G4), then the event row is locked, and then `(user_id, idempotency_key)` is checked in `bookings` **before** running expiry or checking `hold.status === 'ACTIVE'`.
  - Added database `UNIQUE (hold_id)` and `UNIQUE (user_id, idempotency_key)` constraints as a hard safety net.
  - Added explicit test coverage in `tests/guarantees.test.ts` advancing the clock by `+300s` and verifying the retry still returns the original booking.

---

## 4. `node:sqlite` Async Transaction Serialization Under `Promise.all`

- **Issue caught:** Node.js's built-in `node:sqlite` `DatabaseSync` shares a single synchronous handle. When an `async` transaction helper yields across `await` boundaries under `Promise.all` (e.g., 35 concurrent hold requests), a second request can invoke `BEGIN IMMEDIATE` while the first transaction is still open, throwing `"cannot start a transaction within a transaction"`.
- **Fix applied:**
  - Added a promise-chain transaction queue (`txTail`) in `src/db/sqlite.ts` so `SqliteDb.withTransaction` serializes `BEGIN IMMEDIATE` blocks cleanly on the single connection, while `PostgresDb.withTransaction` uses independent connections from `pg.Pool` and relies on PostgreSQL row-level `FOR UPDATE` locks.

---

## 5. PostgreSQL `SUM()` Numeric String Coercion

- **Issue caught:** `node-postgres` (`pg`) returns `SUM(quantity)` (`bigint`/`numeric`) as a JavaScript `string`, whereas SQLite returns a `number`. Leaving it unnormalized would break strict equality `remainingSeats === capacity - activeHolds - confirmedBookings` (`reconciled` check in G5) when running against PostgreSQL.
- **Fix applied:**
  - Explicitly coerced all aggregate and integer columns via `Number(...)` in `src/services/bookingService.ts` (`buildEventSummary`, `createHold`, `confirmHold`, `cancelHold`, `cancelBooking`, `listUserActivity`).

---

## 6. Test Harness Portability Without Port-Binding Dependency

- **Issue caught in test execution:** Running HTTP `fetch` against `127.0.0.1:<ephemeral-port>` in restricted Windows sandbox environments failed with `connect EACCES 127.0.0.1` even when the Express server started.
- **Fix applied:**
  - Updated `tests/helpers.ts` to dispatch real `http.IncomingMessage` / `http.ServerResponse` objects over Node `PassThrough` streams directly into the Express `app` instance. This executes the full Express routing, header/JSON parsing, auth middleware, and error handler under `Promise.all` concurrency without requiring loopback TCP permissions.
