# PROMPTS.md — AI Collaboration Log

> Dated log of prompts used while building **SeatLock**, mistakes or gaps in AI-generated output, and the fixes implemented and verified in Git commits.

---

## Entry 1 — 2026-12-02: Concurrency & No-Oversell (`G1`) — SQLite Async Transaction Collision & DB-Enforced Decrement

- **What I asked for:**
  Implement a dual PostgreSQL (`pg`) and SQLite (`node:sqlite`) database layer where concurrent `createHold` calls cannot oversell capacity (`G1`) and every check happens inside the database rather than in TypeScript `if` statements.
- **What the AI produced:**
  An initial `SqliteDb.withTransaction` wrapper that called `this.db.exec('BEGIN IMMEDIATE')` directly before `await fn(tx)`, paired with a separate `SELECT remaining_seats` + JavaScript `if` guard before `UPDATE`.
- **What was wrong with it:**
  1. Checking `remaining_seats` in JavaScript before `UPDATE` is vulnerable to TOCTOU races under concurrent requests.
  2. With `node:sqlite` (`DatabaseSync`), all queries share a single synchronous connection handle. Under `Promise.all` (e.g., 35 simultaneous HTTP hold requests), Request 2 starts on the event loop while Request 1 is awaiting inside `fn(tx)`, causing SQLite to throw `"cannot start a transaction within a transaction"`.
- **What I did instead:**
  - Removed the application-level `if` check and moved capacity enforcement entirely into SQL: `UPDATE events SET remaining_seats = remaining_seats - ? WHERE id = ? AND remaining_seats >= ?` plus table-level `CHECK (remaining_seats >= 0 AND remaining_seats <= capacity)`.
  - Added a promise-chain mutex (`txTail`) in `SqliteDb.withTransaction` to serialize `BEGIN IMMEDIATE` transactions on the single `DatabaseSync` handle, while keeping `PostgresDb.withTransaction` pooled across independent connections with `SELECT ... FOR UPDATE` row locks.
- **Commit:** `809e33e` — *feat(db): add PostgreSQL and SQLite schema and transactional locking adapters*

---

## Entry 2 — 2026-12-02: Hold Expiry Races & Lock Ordering (`G2` & `G5`)

- **What I asked for:**
  Implement automatic TTL hold expiration (`G2`) using both lazy expiry on read/write and a periodic background sweeper without risking seat double-counting or deadlocks.
- **What the AI produced:**
  A background sweeper that queried expired holds across all events in bulk (`SELECT * FROM holds WHERE status = 'ACTIVE' AND expires_at <= ?`) and updated `holds` before updating `events`.
- **What was wrong with it:**
  1. Updating `holds` first and `events` second creates a classic **lock-order inversion deadlock** against `createHold` / `confirmHold` (which lock `events` first and `holds` second).
  2. If the sweeper and lazy expiry read the same expired hold concurrently without an exclusive per-event lock first, both could add `hold.quantity` back to `events.remaining_seats`, creating phantom seats and breaking `G5`.
- **What I did instead:**
  - Enforced a strict global lock-ordering rule in `BookingService`: every inventory-mutating transaction locks the parent `events` row first (`db.lockEvent(tx, eventId)` -> `SELECT ... FOR UPDATE` on Postgres), then runs `expireHoldsForEventTx`, and asserts `updated.rowCount === expiredRows.length` before adding `totalReturned` to `events.remaining_seats`.
  - Changed `sweepAllExpiredHolds` to fetch distinct `event_id`s and sweep one event per locked transaction.
- **Commit:** `d545e5d` — *feat(api): implement auth, transactional booking service, routes, and hold sweeper*

---

## Entry 3 — 2026-12-02: Idempotent Confirm vs Expiry & Ownership Order (`G3` & `G4`)

- **What I asked for:**
  Implement `POST /api/holds/:id/confirm` so retries with the same `Idempotency-Key` return the exact same booking (`G3`), while blocking other users from touching someone else's hold (`G4`).
- **What the AI produced:**
  An implementation of `confirmHold` that first ran `expireHoldsForEventTx` and rejected `hold.status !== 'ACTIVE'`, and only afterwards checked `bookings` for `(user_id, idempotency_key)`.
- **What was wrong with it:**
  1. If a user confirmed a hold right before its TTL expired (`t = 118s`) and the HTTP response dropped, retrying the confirm with the same `Idempotency-Key` after TTL (`t = 125s`) hit the `hold.status !== 'ACTIVE'` branch and returned `409 Conflict` instead of returning the stored confirmed booking.
  2. Checking `(user_id, idempotency_key)` before `hold.user_id === userId` could leak information or misclassify a cross-user attempt.
- **What I did instead:**
  - Reordered `confirmHold` inside the locked transaction:
    1. Verify hold exists (`404`) and `hold.user_id === userId` (`403 Forbidden`, `G4`).
    2. Lock the event row (`db.lockEvent`).
    3. Look up existing booking by `(user_id, idempotency_key)` **before** checking `hold.status` or running expiry, returning the stored booking (`idempotentReplay: true`) even if the hold's original TTL has since elapsed or the booking was later cancelled (`G3`).
    4. Backed this with `UNIQUE (hold_id)` and `UNIQUE (user_id, idempotency_key)` in SQL.
- **Commit:** `d545e5d` — *feat(api): implement auth, transactional booking service, routes, and hold sweeper*

---

## Entry 4 — 2026-12-02: Concurrency Test Harness Failing With `EACCES` on Loopback Sockets

- **What I asked for:**
  Write an automated HTTP concurrency test suite (`tests/concurrency.test.ts` and `tests/guarantees.test.ts`) firing 35 parallel hold requests and 15 parallel idempotent confirm requests.
- **What the AI produced:**
  A test helper calling `server.listen(0, '127.0.0.1')` and `fetch('http://127.0.0.1:<port>/...')`.
- **What was wrong with it:**
  In sandboxed Windows environments, outbound TCP `connect` to `127.0.0.1` is blocked with `Error: connect EACCES 127.0.0.1`, causing 9 of 10 tests to fail before reaching Express.
- **What I did instead:**
  Rewrote `requestJson` in `tests/helpers.ts` to construct real `http.IncomingMessage` and `http.ServerResponse` objects over Node `PassThrough` streams and dispatch directly into the Express `app` instance. This exercises the full Express middleware, JSON parser, auth headers, and concurrent `Promise.all` execution deterministically without binding TCP sockets.
- **Commit:** `2356dff` — *test: add G1-G5 guarantee and concurrency stress tests*

---

## Entry 5 — 2026-12-02: Unversioned Startup DDL Replaced With Tracked SQL Migrations

- **What I asked for:**
  Ensure database schema management uses proper migrations rather than an ad-hoc DDL array.
- **What the AI produced:**
  Initially, `src/db/schema.ts` exported a `SCHEMA_STATEMENTS` TypeScript string array executed directly on every startup with `CREATE TABLE IF NOT EXISTS`.
- **What was wrong with it:**
  Running raw unversioned DDL arrays from TypeScript has no `schema_migrations` tracking table, no standalone `migrate` command, and makes future schema changes harder to audit or apply safely once in production.
- **What I did instead:**
  Created `migrations/001_initial_schema.sql`, implemented a transactional `runMigrations` runner in `src/db/migrator.ts` backed by a `schema_migrations (version, applied_at)` table, added `npm run migrate` (`src/db/migrate.ts`), updated `Dockerfile` to copy `migrations/`, and removed the redundant `src/db/schema.ts`.
- **Commit:** `19b7d46` — *feat(db): add tracked SQL migrations and schema_migrations runner*

---

## Entry 6 — 2026-12-02: Quantity Cap Mismatch & Strict Overflow Validation

- **What I asked for:**
  Review edge cases around zero, negative, floating-point, and integer-overflow inputs for event capacities and seat holds.
- **What the AI produced:**
  `createEvent` allowed capacities up to `100,000`, while `createHold` hard-rejected `quantity > 100` with `400 Bad Request` and did not explicitly check `Number.isFinite(...)` before `Number.isInteger(...)`.
- **What was wrong with it:**
  1. An event with `capacity = 500` could not accept a valid hold of `150` seats.
  2. Requesting `quantity = 200` on a `10`-seat event returned `400` instead of `409 INSUFFICIENT_SEATS` from the database capacity check.
- **What I did instead:**
  Aligned `createHold` bounds to `1 <= quantity <= 100,000` with explicit `Number.isFinite` + `Number.isInteger` checks, added `INVALID_NAME` / `INVALID_CAPACITY` / `INVALID_QUANTITY` error codes, and added `tests/edge-cases.test.ts` testing `0`, `-1`, `1.5`, `100001`, `Number.MAX_SAFE_INTEGER`, `null`, booleans, `quantity > capacity`, and direct SQL `CHECK` constraint rejection.
- **Commit:** `e3afccc` — *fix(validation): harden overflow/zero/negative bounds and add DB constraint tests*
