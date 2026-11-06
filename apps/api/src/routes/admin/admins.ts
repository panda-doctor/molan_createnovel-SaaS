/**
 * 管理员账号管理：列表 / 创建 / 改角色与状态。仅 `admin:manage`（当前即 super_admin）可用。
 *
 * 三条硬口径：
 *   1. **不做公开注册**：管理员只能由超管在后台创建；`password` 可省略，由服务端生成
 *      一次性初始密码，且只在创建响应里返回这一次（库中只存 scrypt hash，事后无法找回）。
 *   2. **不回传凭据**：列表与任何响应都不出现 password_hash；审计只记 email/name/role。
 *   3. **不能操作自己**：自己把自己降级/禁用会让后台失去唯一的权限入口，
 *      直接 400 `cannot_modify_self`，由另一位超管接手。
 *
 * 审计与业务写入同事务（见 admin/audit.ts）：写业务成功但审计失败会一起回滚。
 */
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { ADMIN_ROLES, isAdminRole, ROLE_LABELS } from '../../admin/permissions';
import { requireAdmin, requirePermission } from '../../admin/session';
import { hashPassword } from '../../crypto';
import { exec, many, now, one, transaction, uid } from '../../db';
import { asyncHandler } from '../../http';

export const adminAdminsRouter = Router();

// 整棵子树先要求管理员会话；权限码再逐条声明（两层缺一不可，与 users.ts 同口径）
adminAdminsRouter.use(requireAdmin);

/** 去掉 0/O/1/l/I 等易混字符：初始密码通常靠口头或聊天工具转交，可抄写优先于熵最大化。 */
const INITIAL_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const INITIAL_PASSWORD_LENGTH = 16;

/**
 * 生成一次性初始密码。
 *
 * 用拒绝采样而不是直接对字节取模：字符集 57 个，256 % 57 != 0，取模会让前几个字符出现得更频繁。
 * 16 位 × log2(57) ≈ 93 bit，足够抵御在线与离线猜测。
 */
function generateInitialPassword(): string {
  const alphabet = INITIAL_PASSWORD_ALPHABET;
  const limit = 256 - (256 % alphabet.length);
  let password = '';
  while (password.length < INITIAL_PASSWORD_LENGTH) {
    for (const byte of randomBytes(INITIAL_PASSWORD_LENGTH)) {
      if (byte >= limit) continue;
      password += alphabet[byte % alphabet.length];
      if (password.length === INITIAL_PASSWORD_LENGTH) break;
    }
  }
  return password;
}

interface AdminRow {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  session_epoch: number;
  must_change_password: number;
  last_login_at: string | null;
  created_at: string;
}

interface AdminSummary {
  id: string;
  email: string;
  name: string;
  role: string;
  roleLabel: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

function toSummary(row: AdminRow): AdminSummary {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    // 库里的角色只会由本文件 / seed.ts 写入四角色之一；未知值原样回显，避免列表整页报错
    roleLabel: isAdminRole(row.role) ? ROLE_LABELS[row.role] : row.role,
    status: row.status,
    mustChangePassword: row.must_change_password === 1,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}

/** 只 SELECT 明确列出的字段：password_hash 连读都不读，杜绝「顺手带出去」。 */
const ADMIN_SELECT = `
  SELECT id, email, name, role, status, session_epoch, must_change_password, last_login_at, created_at
  FROM admin_users
`;

const createSchema = z.object({
  email: z.string({ required_error: '请填写邮箱' }).trim().email('请输入有效的邮箱地址').max(160),
  name: z.string({ required_error: '请填写姓名' }).trim()
    .min(1, '姓名至少 1 个字').max(40, '姓名最多 40 个字'),
  role: z.enum(ADMIN_ROLES, {
    errorMap: () => ({ message: `角色只能是 ${ADMIN_ROLES.join(' / ')}` }),
  }),
  // 省略 = 由服务端生成一次性初始密码；显式指定时最低 8 位，与自助改密口径一致
  password: z.string().min(8, '密码至少 8 位').max(200, '密码最多 200 位').optional(),
}).strict('只接受 email / name / role / password 四个字段');

const patchSchema = z.object({
  role: z.enum(ADMIN_ROLES, {
    errorMap: () => ({ message: `角色只能是 ${ADMIN_ROLES.join(' / ')}` }),
  }).optional(),
  status: z.enum(['active', 'disabled'], {
    errorMap: () => ({ message: 'status 只能是 active / disabled' }),
  }).optional(),
  reason: z.string({ required_error: '请填写变更理由（2–200 字）' }).trim()
    .min(2, '变更理由至少 2 个字').max(200, '变更理由最多 200 个字'),
}).strict('只接受 role / status / reason 三个字段').refine(
  (body) => body.role !== undefined || body.status !== undefined,
  { message: 'role 与 status 至少修改一项' },
);

/** 重置密码/强制下线只接受可选理由，避免把密码写进任何日志或响应。 */
const securityActionSchema = z.object({
  reason: z.string().trim().min(2).max(200).optional(),
}).strict('只接受 reason 字段');

/** 唯一索引才是邮箱重复的最终裁决：并发创建时两个请求都可能先通过存在性检查。 */
function isEmailConflict(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE constraint failed: admin_users.email');
}

adminAdminsRouter.get('/', requirePermission('admin:manage'), (_req, res) => {
  const rows = many<AdminRow>(`${ADMIN_SELECT} ORDER BY created_at DESC, id DESC`);
  res.json({ items: rows.map(toSummary) });
});

adminAdminsRouter.post('/', requirePermission('admin:manage'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  // 登录按小写邮箱匹配，创建时统一归一化，避免 "Ops@…" 与 "ops@…" 变成两个账号
  const email = parsed.data.email.toLowerCase();
  const name = parsed.data.name;
  // 存在性预检只为给出干净的 409；真正的唯一性由下面的唯一索引兜底（见 catch）
  if (one<{ id: string }>('SELECT id FROM admin_users WHERE email = ?', email)) {
    res.status(409).json({ error: 'email_taken', message: '该邮箱已存在管理员账号' });
    return;
  }

  const { role, password: providedPassword } = parsed.data;
  // 只有「未提供密码」才生成并标记首登待改密；显式给密码说明创建者已经决定了凭据
  const initialPassword = providedPassword === undefined ? generateInitialPassword() : undefined;
  const mustChangePassword = initialPassword === undefined ? 0 : 1;
  // scrypt 是同步 CPU 活，放在事务外算，避免持有写锁几十毫秒
  const passwordHash = hashPassword(providedPassword ?? initialPassword!);
  const id = uid();
  const createdAt = now();
  const meta = clientMeta(req);

  try {
    transaction(() => {
      exec(
        `INSERT INTO admin_users
           (id, email, name, password_hash, role, status, session_epoch, must_change_password, last_login_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', 0, ?, NULL, ?)`,
        id, email, name, passwordHash, role, mustChangePassword, createdAt,
      );
      recordAudit({
        admin,
        action: 'admin.create',
        targetType: 'admin',
        targetId: id,
        // 新建没有 before（该列落 NULL）；after 只记身份字段，密码（含初始密码与 hash）绝不进审计
        after: { email, name, role },
        ...meta,
      });
    });
  } catch (error) {
    if (isEmailConflict(error)) {
      res.status(409).json({ error: 'email_taken', message: '该邮箱已存在管理员账号' });
      return;
    }
    throw error;
  }

  res.status(201).json({
    ...toSummary({
      id, email, name, role, status: 'active', session_epoch: 0, must_change_password: mustChangePassword,
      last_login_at: null, created_at: createdAt,
    }),
    // 只在这一条响应里出现；列表接口永不返回
    ...(initialPassword === undefined ? {} : { initialPassword }),
  });
}));

/**
 * 超管重置他人密码：生成一次性密码、标记首登待改密，并前移 session_epoch。
 * 旧会话在下一跳立即失效；密码只在响应出现一次，审计只记动作不记密码。
 */
adminAdminsRouter.post('/:id/reset-password', requirePermission('admin:manage'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = securityActionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const target = one<AdminRow>(`${ADMIN_SELECT} WHERE id = ?`, req.params.id);
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '管理员不存在' });
    return;
  }
  if (target.id === admin.id) {
    res.status(400).json({ error: 'cannot_modify_self', message: '请通过个人中心修改自己的密码' });
    return;
  }

  const initialPassword = generateInitialPassword();
  const nextEpoch = (target.session_epoch ?? 0) + 1;
  const meta = clientMeta(req);

  transaction(() => {
    exec(
      'UPDATE admin_users SET password_hash = ?, must_change_password = 1, session_epoch = ? WHERE id = ?',
      hashPassword(initialPassword), nextEpoch, target.id,
    );
    recordAudit({
      admin,
      action: 'admin.password.reset',
      targetType: 'admin',
      targetId: target.id,
      before: { mustChangePassword: target.must_change_password === 1, sessionEpoch: target.session_epoch ?? 0 },
      after: { mustChangePassword: true, sessionEpoch: nextEpoch },
      reason: parsed.data.reason,
      ...meta,
    });
  });

  res.json({ ok: true, id: target.id, email: target.email, initialPassword });
}));

/** 强制下线：只前移 session_epoch，不动密码；旧 Cookie 下一跳即 401。 */
adminAdminsRouter.post('/:id/force-logout', requirePermission('admin:manage'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = securityActionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const target = one<AdminRow>(`${ADMIN_SELECT} WHERE id = ?`, req.params.id);
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '管理员不存在' });
    return;
  }
  if (target.id === admin.id) {
    res.status(400).json({ error: 'cannot_modify_self', message: '请使用右上角退出登录' });
    return;
  }

  const nextEpoch = (target.session_epoch ?? 0) + 1;
  const meta = clientMeta(req);

  transaction(() => {
    exec('UPDATE admin_users SET session_epoch = ? WHERE id = ?', nextEpoch, target.id);
    recordAudit({
      admin,
      action: 'admin.session.revoke',
      targetType: 'admin',
      targetId: target.id,
      before: { sessionEpoch: target.session_epoch ?? 0 },
      after: { sessionEpoch: nextEpoch },
      reason: parsed.data.reason,
      ...meta,
    });
  });

  res.json({ ok: true, id: target.id });
}));

adminAdminsRouter.patch('/:id', requirePermission('admin:manage'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const { role, status, reason } = parsed.data;

  const target = one<{ id: string; role: string; status: string }>(
    'SELECT id, role, status FROM admin_users WHERE id = ?', req.params.id,
  );
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '管理员不存在' });
    return;
  }

  // 自己降级/禁用等于把后台的权限入口交出去；即使请求值与现状相同也一律拒绝，规则简单可预期。
  // 有这条约束，任何时刻至少保留一名持有 admin:manage 的在职超管（就是操作者本人）。
  if (target.id === admin.id) {
    res.status(400).json({
      error: 'cannot_modify_self',
      message: '不能修改自己的角色或账号状态，请联系其他超级管理员',
    });
    return;
  }

  const roleChanged = role !== undefined && role !== target.role;
  const statusChanged = status !== undefined && status !== target.status;
  const nextRole = role ?? target.role;
  const nextStatus = status ?? target.status;

  // 幂等：提交与现状相同的值不写审计，避免日志里出现「改了但没改」的噪声
  if (!roleChanged && !statusChanged) {
    res.json({ ok: true, id: target.id, role: nextRole, status: nextStatus });
    return;
  }

  const meta = clientMeta(req);
  transaction(() => {
    if (roleChanged) {
      exec('UPDATE admin_users SET role = ? WHERE id = ?', nextRole, target.id);
      recordAudit({
        admin, action: 'admin.role.change', targetType: 'admin', targetId: target.id,
        before: { role: target.role }, after: { role: nextRole }, reason, ...meta,
      });
      // 不必额外吊销会话：currentAdmin 每次请求都查库，角色权限下一跳即生效。
    }
    if (statusChanged) {
      exec('UPDATE admin_users SET status = ? WHERE id = ?', nextStatus, target.id);
      recordAudit({
        admin, action: 'admin.status.change', targetType: 'admin', targetId: target.id,
        before: { status: target.status }, after: { status: nextStatus }, reason, ...meta,
      });
      // 禁用后 currentAdmin 立即拒绝，无需等 Cookie 过期。
    }
  });

  res.json({ ok: true, id: target.id, role: nextRole, status: nextStatus });
}));