<<<<<<< HEAD
<<<<<<< HEAD
# SeatLock — Limited-Capacity Event Booking Backend & App

SeatLock is a limited-capacity ticket & seat reservation system built with **Node.js + TypeScript + Express** and **PostgreSQL** (with built-in **SQLite** support via `node:sqlite` for zero-config local runs and tests).

It is engineered around five strict correctness guarantees under concurrent rush traffic:

| Guarantee | How SeatLock Enforces It |
| --- | --- |
| **G1 — No oversell, ever** | Every hold runs inside a DB transaction that locks the event row (`SELECT ... FOR UPDATE` in PostgreSQL / `BEGIN IMMEDIATE` in SQLite) and executes an atomic conditional update `UPDATE events SET remaining_seats = remaining_seats - ? WHERE id = ? AND remaining_seats >= ?`, backed by `CHECK (remaining_seats >= 0 AND remaining_seats <= capacity)`. |
| **G2 — Holds release themselves** | Holds store an explicit UTC `expires_at` (`now + HOLD_TTL_SECONDS`, default 120s). Both **lazy expiry-on-read/write** and a **background sweeper** transition overdue `ACTIVE` holds to `EXPIRED` and restore seats inside the per-event lock so seats are never double-returned. |
| **G3 — Confirm is idempotent** | `POST /api/holds/:id/confirm` requires an `Idempotency-Key` header (or `idempotencyKey` body field). The `bookings` table enforces `UNIQUE (hold_id)` and `UNIQUE (user_id, idempotency_key)`. Retrying the same key (even concurrently or after the hold TTL passes) returns the stored booking without creating a second row. |
| **G4 — Owners only** | Confirming a hold, cancelling a hold, cancelling a booking, and viewing `/api/my/bookings` all enforce `row.user_id === req.user.id` server-side inside the transaction, returning `403 Forbidden` for any other user's ID. |
| **G5 — The books reconcile** | At every moment, `available = capacity - active_holds - confirmed_bookings`. `GET /api/events` and `GET /api/events/:id` compute all four counters and expose `reconciled: true/false`. |

---

## Project Structure

```text
migrations/
  001_initial_schema.sql # Versioned SQL schema with CHECK & UNIQUE constraints
src/
  config.ts              # Environment configuration
  errors.ts              # Typed HTTP error helpers
  app.ts                 # Express app, static UI, API mount, error handler, sweeper
  server.ts              # Entrypoint
  auth/
    crypto.ts            # scrypt password hashing + HMAC-SHA256 JWT tokens
    middleware.ts        # Bearer & HttpOnly cookie auth middleware
  db/
    migrator.ts          # Transactional SQL migration runner (schema_migrations)
    migrate.ts           # CLI entrypoint for `npm run migrate`
    postgres.ts          # pg Pool adapter with row-level FOR UPDATE locking
    sqlite.ts            # node:sqlite adapter with BEGIN IMMEDIATE & tx queue
  routes/                # /api/auth, /api/events, /api/holds, /api/bookings, /api/my
  services/
    authService.ts       # Signup, login, profile lookup
    bookingService.ts    # Core transactional booking engine + sweeper
public/                  # Frontend SPA (Browse, Create Event, Hold TTL countdown, My Bookings)
tests/
  guarantees.test.ts     # Auth, G2, G3, G4, G5 integration tests
  concurrency.test.ts    # Parallel rush tests for G1 & concurrent idempotency G3
  edge-cases.test.ts     # Migration tracking, zero/negative/overflow, & DB CHECK tests
```

---

## Quick Start (Local)

### Prerequisites
- **Node.js >= 22** (tested with Node 24)
- Optional: **PostgreSQL** (`DATABASE_URL`). If omitted, SeatLock automatically uses a local persistent SQLite database at `./data/seatlock.db`.

### 1. Install dependencies & configure
```bash
npm install
cp .env.example .env
```

### 2. Run migrations & start in development or production mode
```bash
# Run pending SQL migrations (also auto-runs safely on server startup)
npm run migrate

# Development (auto-reloads TypeScript)
npm run dev

# Or build and run compiled JS
npm run build
npm start
```

Open `http://localhost:3000` in your browser.

---

## Running Tests

```bash
npm test
```

What the test suite verifies:
- **`tests/guarantees.test.ts`**:
  - Auth enforcement (`401` on protected routes, duplicate email `409`, bad credentials `401`)
  - **G2**: Hold expiration releases seats via both lazy expiry and `sweepAllExpiredHolds()`; expired holds return `410 Gone` on confirm and cannot double-credit
  - **G3**: Repeated confirms (including after TTL passes) return the exact same booking; reusing a key across holds or changing keys on an already-confirmed hold returns `409`
  - **G4**: Cross-user confirm/cancel attempts return `403 Forbidden`
  - **G5**: Exact reconciliation across mixed holds, expirations, confirmations, and cancellations
- **`tests/concurrency.test.ts`**:
  - **G1**: 35 concurrent users racing for 1 seat each on a 10-seat event → exactly 10 succeed (`201`), 25 get `409`, 0 server errors, `available === 0`
  - **G1**: 20 concurrent users requesting 2 or 3 seats on a 7-seat event → total held `<= 7`, books reconcile
  - **G3**: 15 parallel `confirm` calls with the same `Idempotency-Key` → all return `200` with the exact same `booking.id` and `COUNT(*) = 1` in DB
  - **G1 + G5**: Simultaneous `confirm` and `cancel` on the same hold → exactly one returns `200`, the other returns `409`, and inventory reconciles
- **`tests/edge-cases.test.ts`**:
  - Idempotent SQL migration tracking in `schema_migrations`
  - Rejection of zero, negative, float, boolean, `null`, and overflow (`100001`, `Number.MAX_SAFE_INTEGER`) inputs
  - Requesting `quantity > capacity` returns `409` without mutating inventory; blank/oversized `Idempotency-Key` returns `400`
  - Idempotent confirm retry after booking cancellation returns the stored cancelled booking without re-deducting seats
  - Direct SQL verification of `CHECK (remaining_seats >= 0 AND remaining_seats <= capacity)` and `CHECK (quantity > 0)`

---

## API Reference

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /health` | Public | Health check & active DB dialect (`postgres` or `sqlite`) |
| `POST /api/auth/signup` | Public | Create account (`{ name, email, password }`) |
| `POST /api/auth/login` | Public | Log in (`{ email, password }`) |
| `POST /api/auth/logout` | Public | Clear session cookie |
| `GET /api/auth/me` | Required | Current user profile |
| `GET /api/events` | Required | List events with live `available`, `active_holds`, `confirmed_bookings`, `reconciled` |
| `POST /api/events` | Required | Create event (`{ name, capacity, venue?, startsAt?, description? }`) |
| `GET /api/events/:id` | Required | Get single event with lazy expiry & reconciliation |
| `POST /api/events/:id/holds` | Required | Hold `1..N` seats (`{ quantity }`) for `HOLD_TTL_SECONDS` |
| `POST /api/holds/:id/confirm` | Required | Confirm own hold into booking; requires `Idempotency-Key` header |
| `POST /api/holds/:id/cancel` | Required | Cancel own active hold and return seats |
| `POST /api/bookings/:id/cancel` | Required | Cancel own confirmed booking and return seats |
| `GET /api/my/bookings` | Required | List signed-in user's own holds and bookings |

---

## Deploying to Production (Render + PostgreSQL)

1. Push this repository to GitHub.
2. On **Render**, choose **New + -> Blueprint** and connect the repository (`render.yaml` provisions both the Node web service and a managed PostgreSQL database automatically).
   - Or deploy to **Railway / Fly.io** using the included `Dockerfile` and attach any managed PostgreSQL URL (`Neon`, `Supabase`, `Render Postgres`) via `DATABASE_URL` and set a strong `AUTH_SECRET`.
3. Verify `GET https://<your-app-url>/health` returns `{"ok":true,"dialect":"postgres",...}`.
=======
# snovasys
>>>>>>> 707b69e00b4a3175a84327805ed36e2b84d04e64
=======
# SeatLock
>>>>>>> 95151a739fa4ab4cd41939241a4f35d2c32ccfd8
