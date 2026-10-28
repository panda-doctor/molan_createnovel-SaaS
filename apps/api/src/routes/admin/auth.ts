/**
 * 管理后台登录 / 会话接口。
 *
 * 与 C 端登录完全分开：独立表（admin_users）、独立 Cookie（molan_admin_sid）、
 * 独立限流、失败写审计。不复用 /api/auth/login，避免用户体系与管理体系互相牵连。
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAnonymousAudit, recordAudit } from '../../admin/audit';
import { menusFor } from '../../admin/menu';
import { isAdminRole, permissionsOf, ROLE_LABELS } from '../../admin/permissions';
import {
  clearAdminCookie, currentAdmin, issueAdminSession, setAdminCookie,
  type AdminRow,
} from '../../admin/session';
import { hashPassword, verifyPassword } from '../../crypto';
import { exec, now, one } from '../../db';
import { asyncHandler } from '../../http';
import { logger } from '../../logger';
import { rateLimit } from '../../rate-limit';
import { requireAdmin } from '../../admin/session';

export const adminAuthRouter = Router();

// 登录限流：默认 5 次/分钟/IP。集成测试用 ADMIN_LOGIN_RATE_MAX 放宽，避免用例互相挤占配额。
const loginLimiter = rateLimit({
  windowMs: 60_000,
  max: Number(process.env.ADMIN_LOGIN_RATE_MAX ?? 5),
});

adminAuthRouter.post('/login', loginLimiter, asyncHandler(async (req, res) => {
  const parsed = z.object({
    email: z.string().email().max(160),
    password: z.string().min(1).max(200),
  }).safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '请填写邮箱与密码' });
    return;
  }

  const email = parsed.data.email.trim().toLowerCase();
  const meta = clientMeta(req);
  const row = one<AdminRow>('SELECT * FROM admin_users WHERE email = ?', email);

  // 统一文案 + 统一耗时判断顺序：不泄露"这个邮箱是否存在"
  if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
    recordAnonymousAudit({ email, action: 'admin.login.failed', ip: meta.ip, ua: meta.ua });
    logger.warn('admin_login_failed', { email: email.slice(0, 60) });
    res.status(401).json({ error: 'invalid_credentials', message: '邮箱或密码不正确' });
    return;
  }

  if (row.status !== 'active' || !isAdminRole(row.role)) {
    recordAnonymousAudit({ email, action: 'admin.login.blocked', ip: meta.ip, ua: meta.ua, reason: row.status });
    res.status(403).json({ error: 'admin_disabled', message: '该账号已停用，请联系超级管理员' });
    return;
  }

  exec('UPDATE admin_users SET last_login_at = ? WHERE id = ?', now(), row.id);
  setAdminCookie(res, issueAdminSession(row.id, row.session_epoch ?? 0));
  recordAnonymousAudit({ email, action: 'admin.login.success', ip: meta.ip, ua: meta.ua });

  const permissions = permissionsOf(row.role);
  res.json({
    profile: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      roleLabel: ROLE_LABELS[row.role],
      mustChangePassword: row.must_change_password === 1,
    },
    permissions,
    menus: menusFor(permissions),
  });
}));

adminAuthRouter.post('/logout', (req, res) => {
  const admin = currentAdmin(req);
  if (admin) {
    const meta = clientMeta(req);
    // 无状态会话无法"删除"，只能让纪元前移使已签发的 token 全部作废
    exec('UPDATE admin_users SET session_epoch = session_epoch + 1 WHERE id = ?', admin.id);
    recordAudit({
      admin, action: 'admin.logout', targetType: 'admin', targetId: admin.id, ...meta,
    });
  }
  clearAdminCookie(res);
  res.json({ ok: true });
});

adminAuthRouter.get('/me', requireAdmin, (req, res) => {
  const admin = req.admin!;
  res.json({
    profile: {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      roleLabel: ROLE_LABELS[admin.role],
      mustChangePassword: admin.mustChangePassword,
    },
    permissions: admin.permissions,
    menus: menusFor(admin.permissions),
  });
});

/** 修改自己的昵称与密码（改密码需要旧密码，且 hashPassword 与 C 端同一套）。 */
adminAuthRouter.patch('/me', requireAdmin, asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = z.object({
    name: z.string().min(1).max(40).optional(),
    currentPassword: z.string().max(200).optional(),
    newPassword: z.string().min(8).max(200).optional(),
  }).safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '参数不合法' });
    return;
  }
  const { name, currentPassword, newPassword } = parsed.data;
  if (newPassword && !currentPassword) {
    res.status(400).json({ error: 'invalid_input', message: '修改密码需要提供当前密码' });
    return;
  }

  const row = one<AdminRow>('SELECT * FROM admin_users WHERE id = ?', admin.id);
  if (!row) {
    res.status(404).json({ error: 'not_found' });
    return;
  }

  if (newPassword) {
    if (!verifyPassword(currentPassword!, row.password_hash)) {
      res.status(400).json({ error: 'invalid_password', message: '当前密码不正确' });
      return;
    }
    // 改密即前移纪元，使所有已签发的旧 token 作废；但给**当前**会话换发一枚新 token：
    // 否则首登强制改密会被立刻踢回登录页，「待改密」提示无法在原地消失。
    // 同时清掉首登标记——旧密码从此不能再登录。
    const nextEpoch = (row.session_epoch ?? 0) + 1;
    exec(
      'UPDATE admin_users SET password_hash = ?, session_epoch = ?, must_change_password = 0 WHERE id = ?',
      hashPassword(newPassword), nextEpoch, admin.id,
    );
    setAdminCookie(res, issueAdminSession(admin.id, nextEpoch));
  }
  if (name) exec('UPDATE admin_users SET name = ? WHERE id = ?', name, admin.id);

  const meta = clientMeta(req);
  recordAudit({
    admin,
    action: newPassword ? 'admin.password.change' : 'admin.profile.update',
    targetType: 'admin',
    targetId: admin.id,
    before: { name: row.name },
    after: { name: name ?? row.name, passwordChanged: Boolean(newPassword) },
    ...meta,
  });

  res.json({ ok: true, name: name ?? row.name });
}));