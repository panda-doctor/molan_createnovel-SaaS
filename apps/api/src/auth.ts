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
  /** 内部账号：1 = 绕过方案/额度限制 */
  unlimited: number;
  /** 账号域：customer=普通客户；super=内部超级账号 */
  account_kind: string;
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
  const row = one<AuthUser & { status: string; session_epoch: number }>(
    `SELECT id, email, name, plan, phone, trial_ends_at, plan_expires_at,
            status, session_epoch, unlimited, account_kind
       FROM users WHERE id = ?`,
    payload.userId,
  );
  if (!row) return null;
  // 停用立即失效：每请求查库，不只依赖登录时的检查
  if (row.status !== 'active') return null;
  // 会话纪元不匹配 = 已登出 / 重置过密码 / 被停用过，旧 Cookie 作废
  if ((payload.epoch ?? 0) !== row.session_epoch) return null;
  const { status: _status, session_epoch: _epoch, ...user } = row;
  return user;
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
