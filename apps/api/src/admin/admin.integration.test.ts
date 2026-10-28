import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 管理后台登录与会话隔离（阶段 1 的核心验收）。
 *
 * 四条硬要求：
 *   1. 用户会话 token 不能当管理员用；
 *   2. 禁用账号立即失效（不是等 cookie 过期）；
 *   3. 登出后旧 token 立刻作废（无状态会话靠 session_epoch 吊销）；
 *   4. 登录失败也留审计，但不泄露邮箱是否存在。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.ADMIN_LOGIN_RATE_MAX = '100';

const { createApp } = await import('../app');
const { exec, one, now } = await import('../db');
const { hashPassword, signSession } = await import('../crypto');
const { ADMIN_SESSION_COOKIE } = await import('./session');

let server: Server;
let baseUrl = '';

const EMAIL = 'ops@molan.app';
const PASSWORD = 'correct-horse-battery';
const ADMIN_ID = 'adm-ops-1';

interface AdminMeBody {
  profile: { id: string; email: string; name: string; role: string; roleLabel: string };
  permissions: string[];
  menus: Array<Record<string, unknown>>;
}
interface ErrorBody {
  error?: string;
  message?: string;
}
type LoginBody = AdminMeBody & ErrorBody;

function seedAdmin(overrides: { role?: string; status?: string } = {}): void {
  exec('DELETE FROM admin_users');
  exec('DELETE FROM admin_audit_logs');
  exec(
    `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, last_login_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
    ADMIN_ID, EMAIL, '运营小明', hashPassword(PASSWORD), overrides.role ?? 'ops', overrides.status ?? 'active', now(),
  );
}

async function post<TBody = Record<string, unknown>>(
  path: string,
  payload: unknown,
  cookie?: string,
): Promise<{ status: number; body: TBody; setCookie: string | undefined }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(payload),
  });
  return {
    status: response.status,
    body: (await response.json()) as TBody,
    setCookie: response.headers.getSetCookie?.()[0],
  };
}

async function get<TBody = Record<string, unknown>>(
  path: string,
  cookie?: string,
): Promise<{ status: number; body: TBody }> {
  const response = await fetch(`${baseUrl}${path}`, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: response.status, body: (await response.json()) as TBody };
}

async function patch<TBody = Record<string, unknown>>(
  path: string,
  payload: unknown,
  cookie?: string,
): Promise<{ status: number; body: TBody }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as TBody };
}

const cookieOf = (setCookie: string | undefined): string => (setCookie ?? '').split(';')[0] ?? '';

async function login(): Promise<string> {
  const result = await post<LoginBody>('/api/admin/auth/login', { email: EMAIL, password: PASSWORD });
  return cookieOf(result.setCookie);
}

beforeAll(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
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

beforeEach(() => seedAdmin());

describe('登录', () => {
  it('正确凭据返回 profile + permissions + menus，并下发管理员 Cookie', async () => {
    const { status, body, setCookie } = await post<LoginBody>(
      '/api/admin/auth/login', { email: EMAIL, password: PASSWORD },
    );

    expect(status).toBe(200);
    expect(body.profile.email).toBe(EMAIL);
    expect(body.profile.roleLabel).toBe('运营');
    expect(body.permissions).toContain('user:write');
    // 运营不该有账务与管理员的写权限
    expect(body.permissions).not.toContain('order:write');
    expect(body.permissions).not.toContain('admin:manage');
    // 菜单由后端下发：运营看不到订单与账务
    expect(JSON.stringify(body.menus)).not.toContain('/orders');
    expect(cookieOf(setCookie)).toContain(`${ADMIN_SESSION_COOKIE}=`);
  });

  it('密码错误返回 401，文案不泄露账号是否存在，并写失败审计', async () => {
    const wrong = await post<LoginBody>('/api/admin/auth/login', { email: EMAIL, password: 'wrong-password' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.message).toBe('邮箱或密码不正确');

    // 不存在的邮箱给出完全相同的文案
    const ghost = await post<LoginBody>('/api/admin/auth/login', { email: 'nobody@molan.app', password: 'wrong-password' });
    expect(ghost.status).toBe(401);
    expect(ghost.body.message).toBe(wrong.body.message);

    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.login.failed'")?.n).toBe(2);
  });

  it('禁用账号即使密码正确也拒绝，且写 blocked 审计', async () => {
    seedAdmin({ status: 'disabled' });
    const result = await post<LoginBody>('/api/admin/auth/login', { email: EMAIL, password: PASSWORD });
    expect(result.status).toBe(403);
    expect(result.body.error).toBe('admin_disabled');
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.login.blocked'")?.n).toBe(1);
  });

  it('登录成功会更新 last_login_at', async () => {
    expect(one<{ v: string | null }>('SELECT last_login_at AS v FROM admin_users WHERE id = ?', ADMIN_ID)?.v).toBeNull();
    await login();
    expect(one<{ v: string | null }>('SELECT last_login_at AS v FROM admin_users WHERE id = ?', ADMIN_ID)?.v).toBeTruthy();
  });
});

describe('会话隔离与吊销', () => {
  it('没有 Cookie 访问 /me 返回 401', async () => {
    expect((await get('/api/admin/auth/me')).status).toBe(401);
  });

  it('**用户会话 token 不能当管理员用**（scope 隔离）', async () => {
    const userToken = signSession('some-end-user-id');
    const response = await get('/api/admin/auth/me', `${ADMIN_SESSION_COOKIE}=${userToken}`);
    expect(response.status).toBe(401);
  });

  it('管理员登录后可读 /me，权限与菜单与登录一致', async () => {
    const cookie = await login();
    const me = await get<AdminMeBody>('/api/admin/auth/me', cookie);
    expect(me.status).toBe(200);
    expect(me.body.profile.id).toBe(ADMIN_ID);
    expect(me.body.permissions).toContain('prompt:write');
  });

  it('禁用后同一个 Cookie 立即失效（不等过期）', async () => {
    const cookie = await login();
    expect((await get('/api/admin/auth/me', cookie)).status).toBe(200);

    exec("UPDATE admin_users SET status = 'disabled' WHERE id = ?", ADMIN_ID);
    expect((await get('/api/admin/auth/me', cookie)).status).toBe(401);
  });

  it('登出后旧 token 立刻作废（session_epoch 前移）', async () => {
    const cookie = await login();
    expect((await get('/api/admin/auth/me', cookie)).status).toBe(200);

    await post('/api/admin/auth/logout', {}, cookie);

    // 即使客户端继续重放同一个 token，也应被拒
    expect((await get('/api/admin/auth/me', cookie)).status).toBe(401);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.logout'")?.n).toBe(1);
    // 重新登录仍然可用
    expect((await get('/api/admin/auth/me', await login())).status).toBe(200);
  });
});

describe('个人中心', () => {
  it('改密码需要当前密码；成功后新密码可用、旧密码失效、其他会话被踢', async () => {
    const cookie = await login();

    const wrong = await patch('/api/admin/auth/me', { currentPassword: 'nope', newPassword: 'new-password-123' }, cookie);
    expect(wrong.status).toBe(400);

    const ok = await patch('/api/admin/auth/me', { currentPassword: PASSWORD, newPassword: 'new-password-123' }, cookie);
    expect(ok.status).toBe(200);

    // 改密后旧 token 因纪元前移而失效（响应会另发新 Cookie，浏览器侧用新 token 继续）
    expect((await get('/api/admin/auth/me', cookie)).status).toBe(401);
    // 新密码可登录，旧密码不可
    const relogin = await post<LoginBody>('/api/admin/auth/login', { email: EMAIL, password: 'new-password-123' });
    expect(relogin.status).toBe(200);
    expect((await post<LoginBody>('/api/admin/auth/login', { email: EMAIL, password: PASSWORD })).status).toBe(401);
    // 改密码必须留痕
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.password.change'")?.n).toBe(1);
  });

  it('改昵称写审计且不踢会话', async () => {
    const cookie = await login();
    const result = await patch<{ ok: boolean; name: string }>('/api/admin/auth/me', { name: '运营小二' }, cookie);
    expect(result.status).toBe(200);
    expect(result.body.name).toBe('运营小二');
    expect((await get('/api/admin/auth/me', cookie)).status).toBe(200);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'admin.profile.update'")?.n).toBe(1);
  });
});