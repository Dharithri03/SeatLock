export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    organizer_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    venue TEXT NOT NULL DEFAULT '',
    starts_at TEXT NOT NULL,
    capacity INTEGER NOT NULL CHECK (capacity > 0),
    remaining_seats INTEGER NOT NULL CHECK (remaining_seats >= 0 AND remaining_seats <= capacity),
    created_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS holds (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    hold_id TEXT NOT NULL UNIQUE REFERENCES holds(id),
    event_id TEXT NOT NULL REFERENCES events(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'CANCELLED')),
    idempotency_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, idempotency_key)
  )`,

  `CREATE INDEX IF NOT EXISTS idx_holds_event_status_expires
   ON holds (event_id, status, expires_at)`,

  `CREATE INDEX IF NOT EXISTS idx_holds_status_expires
   ON holds (status, expires_at)`,

  `CREATE INDEX IF NOT EXISTS idx_holds_user_created
   ON holds (user_id, created_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_bookings_event_status
   ON bookings (event_id, status)`,

  `CREATE INDEX IF NOT EXISTS idx_bookings_user_created
   ON bookings (user_id, created_at DESC)`,
];
