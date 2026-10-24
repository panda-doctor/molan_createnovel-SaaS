import type { NextFunction, Request, Response } from 'express';
import { one } from './db';
import { SESSION_COOKIE } from './config';
import { verifySession } from './crypto';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  plan: string;
  phone: string | null;
  trial_ends_at: string | null;
  /** 付费方案到期时间；NULL 表示试用或未购买 */
  plan_expires_at: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function currentUser(req: Request): AuthUser | null {
  const payload = verifySession(req.cookies?.[SESSION_COOKIE]);
  if (!payload) return null;
  const row = one<AuthUser>(
    'SELECT id, email, name, plan, phone, trial_ends_at, plan_expires_at FROM users WHERE id = ?',
    payload.userId,
  );
  return row ?? null;
}

/** 所有 /api/books、/api/chapters 必须经过此中间件，禁止用前端传入的 book_id 直接查。 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'unauthorized', message: '请先登录' });
    return;
  }
  req.user = user;
  next();
}
