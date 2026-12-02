export type DbDialect = 'postgres' | 'sqlite';

export interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  created_at: string;
}

export interface EventRow {
  id: string;
  organizer_id: string;
  name: string;
  description: string;
  venue: string;
  starts_at: string;
  capacity: number;
  remaining_seats: number;
  created_at: string;
}

export type HoldStatus = 'ACTIVE' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';

export interface HoldRow {
  id: string;
  event_id: string;
  user_id: string;
  quantity: number;
  status: HoldStatus;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

export interface BookingRow {
  id: string;
  hold_id: string;
  event_id: string;
  user_id: string;
  quantity: number;
  status: BookingStatus;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<{ rowCount: number }>;
}

export interface DbClient extends DbExecutor {
  readonly dialect: DbDialect;
  init(): Promise<void>;
  close(): Promise<void>;
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  lockEvent(tx: DbExecutor, eventId: string): Promise<EventRow | null>;
}
