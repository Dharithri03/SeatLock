import { Router, type NextFunction, type Request, type Response } from 'express';
import { AUTH_COOKIE_NAME } from '../auth/middleware';
import { AppError } from '../errors';
import type { AuthService } from '../services/authService';

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };
}

export function createAuthRouter(
  authService: AuthService,
  authMiddleware: ReturnType<typeof import('../auth/middleware').createAuthMiddleware>,
  isProd: boolean,
): Router {
  const router = Router();

  const setAuthCookie = (res: Response, token: string): void => {
    res.cookie(AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProd,
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  };

  router.post(
    '/signup',
    asyncHandler(async (req, res) => {
      const { name, email, password } = req.body ?? {};
      const result = await authService.signup({ name, email, password });
      setAuthCookie(res, result.token);
      res.status(201).json(result);
    }),
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const { email, password } = req.body ?? {};
      const result = await authService.login({ email, password });
      setAuthCookie(res, result.token);
      res.status(200).json(result);
    }),
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    res.status(200).json({ ok: true });
  });

  router.get(
    '/me',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const userId = req.user?.id;
      if (!userId) throw AppError.unauthorized();
      const user = await authService.getUserById(userId);
      if (!user) throw AppError.unauthorized('User account no longer exists');
      res.status(200).json({ user });
    }),
  );

  return router;
}
