import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors';
import { verifyToken } from './crypto';

export const AUTH_COOKIE_NAME = 'seatlock_token';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  return cookies[AUTH_COOKIE_NAME] || null;
}

export function createAuthMiddleware(authSecret: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractToken(req);
    if (!token) {
      next(AppError.unauthorized('Authentication required'));
      return;
    }

    const payload = verifyToken(token, authSecret);
    if (!payload) {
      next(AppError.unauthorized('Invalid or expired session token'));
      return;
    }

    req.user = {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
    };
    next();
  };
}
