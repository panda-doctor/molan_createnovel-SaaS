/**
 * 管理员会话。
 *
 * 与用户会话完全隔离：独立 Cookie（molan_admin_sid）、独立 TTL（8 小时）、签名里带 scope='admin'。
 * crypto.ts 的 verifySession 会校验 scope，因此用户 cookie 无法冒充管理员，反之亦然。
 *
 * 不做"记住我"：管理后台长期在线没有收益，只有风险。
 */
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { signSession, verifySession } from '../crypto';
import { one } from '../db';
import { can, isAdminRole, permissionsOf, type AdminRole, type Permission } from './permissions';

export const ADMIN_SESSION_COOKIE = 'molan_admin_sid';
/** 8 小时：一个工作日的长度，够用又不至于长期在线 */
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export interface AdminRow {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  password_hash: string;
  session_epoch: number;
  must_change_password: number;
  last_login_at: string | null;
  created_at: string;
}

export interface AdminContext {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  permissions: Permission[];
  /** 仍在用超管分配的一次性初始密码时为 true，改密成功后清零 */
  mustChangePassword: boolean;
}

// 与 auth.ts 的 req.user 同型：挂在 Express.Request 上，供后续中间件使用
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      admin?: AdminContext;
    }
  }
}

export function issueAdminSession(adminId: string, epoch = 0): string {
  return signSession(adminId, { scope: 'admin', ttlMs: ADMIN_SESSION_TTL_MS, epoch });
}

export function setAdminCookie(res: Response, token: string): void {
  res.cookie(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/',
    maxAge: ADMIN_SESSION_TTL_MS,
  });
}

export function clearAdminCookie(res: Response): void {
  res.clearCookie(ADMIN_SESSION_COOKIE, { path: '/' });
}

function toContext(row: AdminRow): AdminContext | null {
  if (!isAdminRole(row.role)) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    permissions: permissionsOf(row.role),
    mustChangePassword: row.must_change_password === 1,
  };
}

/** 从 Cookie 解析管理员；每次请求都查库，确保禁用/改角色/登出立即生效。 */
export function currentAdmin(req: Request): AdminContext | null {
  const payload = verifySession(req.cookies?.[ADMIN_SESSION_COOKIE], 'admin');
  if (!payload) return null;
  const row = one<AdminRow>('SELECT * FROM admin_users WHERE id = ?', payload.userId);
  if (!row || row.status !== 'active') return null;
  // 会话纪元不一致说明该 token 已被吊销（登出、改密码、强制下线）
  if ((payload.epoch ?? 0) !== (row.session_epoch ?? 0)) return null;
  return toContext(row);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const admin = currentAdmin(req);
  if (!admin) {
    res.status(401).json({ error: 'unauthorized', message: '请先登录管理后台' });
    return;
  }
  req.admin = admin;
  next();
}

/**
 * 端点级权限校验。前端隐藏菜单只是体验——真正的边界在这里，
 * 所以每个写接口都必须显式声明权限码。
 */
export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const admin = req.admin;
    if (!admin) {
      res.status(401).json({ error: 'unauthorized', message: '请先登录管理后台' });
      return;
    }
    if (!can(admin.role, permission)) {
      res.status(403).json({ error: 'forbidden', message: `缺少权限：${permission}` });
      return;
    }
    next();
  };
}

/** 需要多个权限之一（例如列表页可能接受多种读权限）。 */
export function requireAnyPermission(...permissions: Permission[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const admin = req.admin;
    if (!admin) {
      res.status(401).json({ error: 'unauthorized', message: '请先登录管理后台' });
      return;
    }
    if (!permissions.some((permission) => can(admin.role, permission))) {
      res.status(403).json({ error: 'forbidden', message: `缺少权限：${permissions.join(' / ')}` });
      return;
    }
    next();
  };
}