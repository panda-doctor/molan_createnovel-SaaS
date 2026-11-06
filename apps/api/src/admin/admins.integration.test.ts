import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 超管在后台创建管理员（不做公开注册）的接口验收。
 *
 * 重点不是 CRUD，而是四条边界：
 *   1. 没有 admin:manage 的角色连列表都读不到，创建更不行；
 *   2. 初始密码只出现一次——创建响应里有，列表/审计里都没有，库里只有 scrypt hash；
 *   3. 首登标记跟着密码走：自动生成 → must_change_password=1 → 本人改密后归 0；
 *   4. 超管不能改自己（降级/禁用），否则后台会失去权限入口。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-admins-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.ADMIN_LOGIN_RATE_MAX = '100';

const { createApp } = await import('../app');
const { __resetRateLimit } = await import('../rate-limit');
const { exec, now, one } = await import('../db');
const { hashPassword } = await import('../crypto');

let server: Server;
let baseUrl = '';

const ROOT_ID = 'adm-root';
const ROOT_EMAIL = 'root@molan.app';
const ROOT_PASSWORD = 'root-password-123';
const OPS_ID = 'adm-ops';
const OPS_EMAIL = 'ops@molan.app';
const OPS_PASSWORD = 'ops-password-123';
// 只派生两次 scrypt，两个种子账号复用各自 hash，避免 beforeEach 拖慢整个文件
const ROOT_HASH = hashPassword(ROOT_PASSWORD);
const OPS_HASH = hashPassword(OPS_PASSWORD);

interface AdminItem {
  id: string;
  email: string;
  name: string;
  role: string;
  roleLabel: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** 只在创建响应里出现，且仅当密码由服务端生成 */
  initialPassword?: string;
}
interface ProfileBody {
  profile: {
    id: string;
    email: string;
    name: string;
    role: string;
    roleLabel: string;
    mustChangePassword: boolean;
  };
  permissions: string[];
  menus: unknown[];
}
interface Body {
  error?: string;
  message?: string;
  ok?: boolean;
  role?: string;
  status?: string;
}
type ListBody = { items: AdminItem[] };
interface AuditRow {
  admin_email: string;
  target_type: string;
  target_id: string;
  before_json: string | null;
  after_json: string | null;
  reason: string;
}
interface ApiResult<T> { status: number; body: T; setCookie: string }

async function call<T>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(options.cookie ? { Cookie: options.cookie } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const setCookie = response.headers.getSetCookie?.()[0] ?? '';
  return { status: response.status, body: (await response.json()) as T, setCookie };
}

const cookieOf = (setCookie: string): string => setCookie.split(';')[0] ?? '';

async function login(email: string, password: string): Promise<string> {
  const result = await call<ProfileBody>('POST', '/api/admin/auth/login', {
    body: { email, password },
  });
  return cookieOf(result.setCookie);
}

function seedAdmins(): void {
  __resetRateLimit();
  exec('DELETE FROM admin_audit_logs');
  exec('DELETE FROM admin_users');
  exec(
    `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, must_change_password, last_login_at, created_at)
     VALUES (?, ?, ?, ?, 'super_admin', 'active', 0, 0, NULL, ?)`,
    ROOT_ID, ROOT_EMAIL, '根超管', ROOT_HASH, now(),
  );
  exec(
    `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, must_change_password, last_login_at, created_at)
     VALUES (?, ?, ?, ?, 'ops', 'active', 0, 0, NULL, ?)`,
    OPS_ID, OPS_EMAIL, '运营小明', OPS_HASH, now(),
  );
}

async function createAdmin(
  cookie: string,
  body: unknown = { email: 'new@molan.app', name: '新运营', role: 'ops' },
): Promise<ApiResult<AdminItem & { error?: string; message?: string }>> {
  return call<AdminItem & { error?: string; message?: string }>('POST', '/api/admin/admins', { cookie, body });
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

beforeEach(seedAdmins);

describe('权限边界', () => {
  it('ops 没有 admin:manage：列表与创建都 403，且不落库、不写审计', async () => {
    const cookie = await login(OPS_EMAIL, OPS_PASSWORD);

    expect((await call('GET', '/api/admin/admins', { cookie })).status).toBe(403);

    const created = await createAdmin(cookie);
    expect(created.status).toBe(403);
    expect(created.body.error).toBe('forbidden');

    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM admin_users')?.n).toBe(2);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.create'")?.n).toBe(0);
  });
});

describe('创建管理员', () => {
  it('省略 password：生成 16 位易抄写初始密码，库里只存 hash 且置首登待改密', async () => {
    const created = await createAdmin(await login(ROOT_EMAIL, ROOT_PASSWORD), {
      email: 'New.Ops@Molan.app',
      name: '新运营',
      role: 'ops',
    });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      email: 'new.ops@molan.app',
      name: '新运营',
      role: 'ops',
      roleLabel: '运营',
      status: 'active',
      mustChangePassword: true,
      lastLoginAt: null,
    });
    const initialPassword = created.body.initialPassword;
    expect(initialPassword).toMatch(/^[A-HJ-NP-Za-km-z2-9]{16}$/);
    // 易混字符 0 / O / 1 / l / I 一个都不该出现（字符集本身已排除）
    expect(initialPassword).not.toMatch(/[0O1lI]/);

    const row = one<{ password_hash: string; must_change_password: number }>(
      'SELECT password_hash, must_change_password FROM admin_users WHERE email = ?', 'new.ops@molan.app',
    );
    expect(row?.must_change_password).toBe(1);
    expect(row?.password_hash.startsWith('scrypt$')).toBe(true);
    expect(row?.password_hash).not.toContain(initialPassword!);
  });

  it('列表不返回 password_hash，也不带 initialPassword（初始密码只出现一次）', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const created = await createAdmin(cookie, { email: 'list@molan.app', name: '客服小周', role: 'support' });
    expect(created.status).toBe(201);
    const initialPassword = created.body.initialPassword!;

    const list = await call<ListBody>('GET', '/api/admin/admins', { cookie });
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(3);

    const text = JSON.stringify(list.body);
    expect(text).not.toContain(initialPassword);
    expect(text).not.toMatch(/"password(_hash)?"\s*:/);
    expect(text).not.toMatch(/"initialPassword"\s*:/);

    const listed = list.body.items.find((item) => item.email === 'list@molan.app')!;
    expect(listed).toMatchObject({ roleLabel: '客服', status: 'active', mustChangePassword: true });
    // 字段白名单：多一个 password_hash 就会在这里失败
    expect(Object.keys(listed).sort()).toEqual([
      'createdAt', 'email', 'id', 'lastLoginAt', 'mustChangePassword',
      'name', 'role', 'roleLabel', 'status',
    ]);
  });

  it('初始密码能登录且 profile.mustChangePassword 为 true；本人改密后变 false', async () => {
    const rootCookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const created = await createAdmin(rootCookie, { email: 'first@molan.app', name: '首登运营', role: 'ops' });
    const initialPassword = created.body.initialPassword!;

    const firstLogin = await call<ProfileBody>('POST', '/api/admin/auth/login', {
      body: { email: 'first@molan.app', password: initialPassword },
    });
    expect(firstLogin.status).toBe(200);
    expect(firstLogin.body.profile.mustChangePassword).toBe(true);
    const newAdminCookie = cookieOf(firstLogin.setCookie);

    const me = await call<ProfileBody>('GET', '/api/admin/auth/me', { cookie: newAdminCookie });
    expect(me.status).toBe(200);
    expect(me.body.profile.mustChangePassword).toBe(true);

    const changed = await call<Body>('PATCH', '/api/admin/auth/me', {
      cookie: newAdminCookie,
      body: { currentPassword: initialPassword, newPassword: 'brand-new-password-1' },
    });
    expect(changed.status).toBe(200);
    // 改密会前移会话纪元：旧 token 作废，但响应给当前会话换发新 token（前端据此刷新 store）
    expect((await call('GET', '/api/admin/auth/me', { cookie: newAdminCookie })).status).toBe(401);
    const rotatedCookie = cookieOf(changed.setCookie);
    expect(rotatedCookie).toContain('molan_admin_sid=');
    const meAfter = await call<ProfileBody>('GET', '/api/admin/auth/me', { cookie: rotatedCookie });
    expect(meAfter.status).toBe(200);
    expect(meAfter.body.profile.mustChangePassword).toBe(false);

    // 新密码可登录且不再提示改密；旧初始密码立即失效
    const relogin = await call<ProfileBody>('POST', '/api/admin/auth/login', {
      body: { email: 'first@molan.app', password: 'brand-new-password-1' },
    });
    expect(relogin.status).toBe(200);
    expect(relogin.body.profile.mustChangePassword).toBe(false);
    expect((await call('POST', '/api/admin/auth/login', {
      body: { email: 'first@molan.app', password: initialPassword },
    })).status).toBe(401);
    expect(one<{ must_change_password: number }>(
      'SELECT must_change_password FROM admin_users WHERE email = ?', 'first@molan.app',
    )?.must_change_password).toBe(0);

    // 列表侧同步变回 false（超管自己的会话不受影响）
    const listAfter = await call<ListBody>('GET', '/api/admin/admins', { cookie: rootCookie });
    expect(listAfter.body.items.find((item) => item.email === 'first@molan.app')?.mustChangePassword).toBe(false);
  });

  it('显式提供 password：不生成 initialPassword，首登标记保持 0', async () => {
    const created = await createAdmin(await login(ROOT_EMAIL, ROOT_PASSWORD), {
      email: 'explicit@molan.app',
      name: '财务老周',
      role: 'finance',
      password: 'explicit-password-1',
    });

    expect(created.status).toBe(201);
    expect('initialPassword' in created.body).toBe(false);
    expect(created.body).toMatchObject({ roleLabel: '财务', mustChangePassword: false });
    expect(one<{ must_change_password: number }>(
      'SELECT must_change_password FROM admin_users WHERE email = ?', 'explicit@molan.app',
    )?.must_change_password).toBe(0);

    const loginResult = await call<ProfileBody>('POST', '/api/admin/auth/login', {
      body: { email: 'explicit@molan.app', password: 'explicit-password-1' },
    });
    expect(loginResult.status).toBe(200);
    expect(loginResult.body.profile.mustChangePassword).toBe(false);
  });

  it('邮箱重复返回 409 email_taken（大小写不敏感），且不写第二条审计', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    expect((await createAdmin(cookie, { email: 'dup@molan.app', name: '运营甲', role: 'ops' })).status).toBe(201);

    const dup = await createAdmin(cookie, { email: 'DUP@Molan.app', name: '运营乙', role: 'finance' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('email_taken');
    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM admin_users')?.n).toBe(3);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.create'")?.n).toBe(1);
  });

  it('参数不合法返回 400：邮箱/姓名/角色/多余字段/过短密码', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    for (const body of [
      { email: 'not-an-email', name: '运营', role: 'ops' },
      { email: 'ok@molan.app', name: '', role: 'ops' },
      { email: 'ok@molan.app', name: '名'.repeat(41), role: 'ops' },
      { email: 'ok@molan.app', name: '运营', role: 'owner' },
      { email: 'ok@molan.app', name: '运营', role: 'ops', extra: true },
      { email: 'ok@molan.app', name: '运营', role: 'ops', password: 'short' },
    ]) {
      expect((await createAdmin(cookie, body)).status).toBe(400);
    }
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.create'")?.n).toBe(0);
  });
});

describe('改角色 / 改状态', () => {
  it('超管改自己：降级或禁用都 400 cannot_modify_self，库与审计都不动', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);

    for (const body of [
      { role: 'ops', reason: '想转为运营' },
      { status: 'disabled', reason: '想停用自己的账号' },
    ]) {
      const result = await call<Body>('PATCH', `/api/admin/admins/${ROOT_ID}`, { cookie, body });
      expect(result.status).toBe(400);
      expect(result.body.error).toBe('cannot_modify_self');
    }

    expect(one<{ role: string; status: string }>(
      'SELECT role, status FROM admin_users WHERE id = ?', ROOT_ID,
    )).toMatchObject({ role: 'super_admin', status: 'active' });
    expect(one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action IN ('admin.role.change', 'admin.status.change')",
    )?.n).toBe(0);
  });

  it('改他人角色与状态：落库，审计 before/after 只含被改字段', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);

    const roleChange = await call<Body>('PATCH', `/api/admin/admins/${OPS_ID}`, {
      cookie, body: { role: 'finance', reason: '轮岗到财务' },
    });
    expect(roleChange.status).toBe(200);
    expect(roleChange.body).toMatchObject({ ok: true, id: OPS_ID, role: 'finance', status: 'active' });

    const roleAudit = one<AuditRow>(
      "SELECT admin_email, target_type, target_id, before_json, after_json, reason FROM admin_audit_logs WHERE action = 'admin.role.change'",
    );
    expect(roleAudit).toMatchObject({ admin_email: ROOT_EMAIL, target_type: 'admin', target_id: OPS_ID, reason: '轮岗到财务' });
    expect(JSON.parse(roleAudit?.before_json ?? 'null')).toEqual({ role: 'ops' });
    expect(JSON.parse(roleAudit?.after_json ?? 'null')).toEqual({ role: 'finance' });

    const opsCookie = await login(OPS_EMAIL, OPS_PASSWORD);
    const statusChange = await call<Body>('PATCH', `/api/admin/admins/${OPS_ID}`, {
      cookie, body: { status: 'disabled', reason: '已离职' },
    });
    expect(statusChange.status).toBe(200);
    expect(statusChange.body).toMatchObject({ ok: true, role: 'finance', status: 'disabled' });
    expect(one<{ status: string }>('SELECT status FROM admin_users WHERE id = ?', OPS_ID)?.status).toBe('disabled');

    // 禁用立即生效：既有会话下一跳即 401，重新登录 403
    expect((await call('GET', '/api/admin/auth/me', { cookie: opsCookie })).status).toBe(401);
    expect((await call<Body>('POST', '/api/admin/auth/login', {
      body: { email: OPS_EMAIL, password: OPS_PASSWORD },
    })).status).toBe(403);

    const statusAudit = one<AuditRow>(
      "SELECT admin_email, target_type, target_id, before_json, after_json, reason FROM admin_audit_logs WHERE action = 'admin.status.change'",
    );
    expect(statusAudit).toMatchObject({ target_id: OPS_ID, reason: '已离职' });
    expect(JSON.parse(statusAudit?.before_json ?? 'null')).toEqual({ status: 'active' });
    expect(JSON.parse(statusAudit?.after_json ?? 'null')).toEqual({ status: 'disabled' });
  });

  it('提交与现状相同的值：200 幂等且不写审计；缺理由 / 非法角色 / 目标不存在分别 400、404', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const same = await call<Body>('PATCH', `/api/admin/admins/${OPS_ID}`, {
      cookie, body: { role: 'ops', status: 'active', reason: '重复提交相同状态' },
    });
    expect(same.status).toBe(200);
    expect(one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action IN ('admin.role.change', 'admin.status.change')",
    )?.n).toBe(0);

    for (const body of [
      { role: 'ops' },
      { role: 'ops', reason: 'x' },
      { role: 'owner', reason: '非法角色' },
      { status: 'deleted', reason: '非法状态' },
      { role: 'ops', reason: '正常理由', extra: 1 },
    ]) {
      expect((await call('PATCH', `/api/admin/admins/${OPS_ID}`, { cookie, body })).status).toBe(400);
    }

    const ghost = await call<Body>('PATCH', '/api/admin/admins/adm-nobody', {
      cookie, body: { role: 'finance', reason: '目标不存在' },
    });
    expect(ghost.status).toBe(404);
  });
});

describe('首登强制改密与管理员安全操作', () => {
  it('初始密码未修改时业务接口 403 must_change_password；改密后恢复', async () => {
    const rootCookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const created = await createAdmin(rootCookie, {
      email: 'first@molan.app', name: '首登运营', role: 'ops',
    });
    const initialPassword = created.body.initialPassword!;

    const firstLogin = await call<ProfileBody>('POST', '/api/admin/auth/login', {
      body: { email: 'first@molan.app', password: initialPassword },
    });
    const firstCookie = cookieOf(firstLogin.setCookie);

    const blocked = await call<{ error?: string }>('GET', '/api/admin/users', { cookie: firstCookie });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('must_change_password');
    // 个人中心仍可访问（否则无法改密）
    expect((await call('GET', '/api/admin/auth/me', { cookie: firstCookie })).status).toBe(200);

    const changed = await call<Body>('PATCH', '/api/admin/auth/me', {
      cookie: firstCookie,
      body: { currentPassword: initialPassword, newPassword: 'new-password-123' },
    });
    expect(changed.status).toBe(200);

    // 改密会前移 epoch 并换发 Cookie，必须用响应里的新 Cookie
    const freshCookie = cookieOf(changed.setCookie);
    expect((await call('GET', '/api/admin/users', { cookie: freshCookie })).status).toBe(200);
  });

  it('超管重置密码：旧会话立即 401，新密码可登录且 mustChangePassword=true，写审计', async () => {
    const rootCookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const created = await createAdmin(rootCookie, {
      email: 'reset@molan.app', name: '重置对象', role: 'support', password: 'old-password-123',
    });
    const targetCookie = await login('reset@molan.app', 'old-password-123');

    const reset = await call<{ ok?: boolean; initialPassword?: string; email?: string }>(
      'POST', `/api/admin/admins/${created.body.id}/reset-password`,
      { cookie: rootCookie, body: { reason: '用户忘记密码' } },
    );
    expect(reset.status).toBe(200);
    expect(reset.body.initialPassword).toBeTruthy();

    expect((await call('GET', '/api/admin/auth/me', { cookie: targetCookie })).status).toBe(401);

    const relogin = await call<ProfileBody>('POST', '/api/admin/auth/login', {
      body: { email: 'reset@molan.app', password: reset.body.initialPassword! },
    });
    expect(relogin.status).toBe(200);
    expect(relogin.body.profile.mustChangePassword).toBe(true);

    const audit = one<AuditRow>(
      `SELECT admin_email, target_type, target_id, before_json, after_json, reason
       FROM admin_audit_logs WHERE action = 'admin.password.reset'`,
    );
    expect(audit).toMatchObject({ target_type: 'admin', target_id: created.body.id, reason: '用户忘记密码' });
  });

  it('强制下线：旧会话立即 401，密码不变可重新登录，写审计', async () => {
    const rootCookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const created = await createAdmin(rootCookie, {
      email: 'kick@molan.app', name: '离职对象', role: 'ops', password: 'kick-password-123',
    });
    const targetCookie = await login('kick@molan.app', 'kick-password-123');

    const kicked = await call<Body>(
      'POST', `/api/admin/admins/${created.body.id}/force-logout`,
      { cookie: rootCookie, body: { reason: '已离职' } },
    );
    expect(kicked.status).toBe(200);
    expect((await call('GET', '/api/admin/auth/me', { cookie: targetCookie })).status).toBe(401);

    const relogin = await login('kick@molan.app', 'kick-password-123');
    expect((await call('GET', '/api/admin/auth/me', { cookie: relogin })).status).toBe(200);

    const audit = one<AuditRow>(
      `SELECT admin_email, target_type, target_id, before_json, after_json, reason
       FROM admin_audit_logs WHERE action = 'admin.session.revoke'`,
    );
    expect(audit).toMatchObject({ target_type: 'admin', target_id: created.body.id, reason: '已离职' });
  });

  it('审计读接口：超管可按动作过滤；ops 无权限；不能对自己重置/强制下线', async () => {
    const rootCookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    await createAdmin(rootCookie, { email: 'audit2@molan.app', name: '审计对象', role: 'support' });

    const audit = await call<{
      items: Array<{ action: string; adminEmail: string; targetType: string }>;
      total: number;
    }>('GET', '/api/admin/audit?action=admin.create', { cookie: rootCookie });
    expect(audit.status).toBe(200);
    expect(audit.body.total).toBe(1);
    expect(audit.body.items[0]).toMatchObject({
      action: 'admin.create', adminEmail: ROOT_EMAIL, targetType: 'admin',
    });

    const opsCookie = await login(OPS_EMAIL, OPS_PASSWORD);
    expect((await call('GET', '/api/admin/audit', { cookie: opsCookie })).status).toBe(403);

    for (const path of ['reset-password', 'force-logout']) {
      const self = await call<Body>('POST', `/api/admin/admins/${ROOT_ID}/${path}`, {
        cookie: rootCookie, body: { reason: '尝试操作自己' },
      });
      expect(self.status).toBe(400);
      expect(self.body.error).toBe('cannot_modify_self');
    }
  });
});

describe('审计', () => {
  it('admin.create 落库：before 为 null，after 只有 email/name/role，任何位置都没有密码', async () => {
    const cookie = await login(ROOT_EMAIL, ROOT_PASSWORD);
    const created = await createAdmin(cookie, { email: 'audit@molan.app', name: '审计对象', role: 'support' });
    const initialPassword = created.body.initialPassword!;

    const audit = one<AuditRow>(
      `SELECT admin_email, target_type, target_id, before_json, after_json, reason
       FROM admin_audit_logs WHERE action = 'admin.create'`,
    );
    expect(audit).toMatchObject({ admin_email: ROOT_EMAIL, target_type: 'admin', target_id: created.body.id });
    // 新建没有前值：列落 SQL NULL（而不是字符串 "null"）
    expect(audit?.before_json).toBeNull();
    expect(JSON.parse(audit?.after_json ?? 'null')).toEqual({
      email: 'audit@molan.app', name: '审计对象', role: 'support',
    });

    const auditText = JSON.stringify(audit);
    expect(auditText).not.toContain(initialPassword);
    expect(auditText).not.toMatch(/password/i);
  });
});