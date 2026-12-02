import crypto from 'node:crypto';
import { hashPassword, signToken, verifyPassword } from '../auth/crypto';
import type { DbClient, UserRow } from '../db';
import { AppError } from '../errors';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  created_at: string;
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    created_at: row.created_at,
  };
}

export class AuthService {
  constructor(
    private readonly db: DbClient,
    private readonly authSecret: string,
  ) {}

  async signup(input: {
    name?: string;
    email: string;
    password: string;
  }): Promise<{ user: PublicUser; token: string }> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    const rawName = typeof input.name === 'string' ? input.name.trim() : '';
    const derivedName = (email.split('@')[0] || 'User').replace(/[^a-zA-Z0-9._-]/g, '') || 'User';
    const name =
      input.name === undefined
        ? derivedName.length >= 2
          ? derivedName.slice(0, 80)
          : `${derivedName} User`
        : rawName;

    if (name.length < 2 || name.length > 80) {
      throw AppError.badRequest('Name must be between 2 and 80 characters');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw AppError.badRequest('Please enter a valid email address');
    }
    if (password.length < 6 || password.length > 128) {
      throw AppError.badRequest('Password must be between 6 and 128 characters');
    }

    const id = crypto.randomUUID();
    const passwordHash = hashPassword(password);
    const createdAt = new Date().toISOString();

    try {
      await this.db.execute(
        'INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, name, email, passwordHash, createdAt],
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('unique') || msg.includes('duplicate')) {
        throw AppError.conflict('An account with this email already exists', 'EMAIL_EXISTS');
      }
      throw err;
    }

    const user: PublicUser = { id, name, email, created_at: createdAt };
    const token = signToken(user, this.authSecret);
    return { user, token };
  }

  async login(input: {
    email: string;
    password: string;
  }): Promise<{ user: PublicUser; token: string }> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';

    if (!email || !password) {
      throw AppError.badRequest('Email and password are required');
    }

    const row = await this.db.queryOne<UserRow>('SELECT * FROM users WHERE email = ?', [email]);
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw AppError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const user = toPublicUser(row);
    const token = signToken(user, this.authSecret);
    return { user, token };
  }

  async getUserById(userId: string): Promise<PublicUser | null> {
    const row = await this.db.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [userId]);
    return row ? toPublicUser(row) : null;
  }
}
