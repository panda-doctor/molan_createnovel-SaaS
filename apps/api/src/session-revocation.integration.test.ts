import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 会话吊销（R4）回归：用户登出 / 重置密码 / 被停用后，旧 Cookie 必须立即 401。
 * 同时锁住两点兼容性：存量 token（无 epoch）仍然可用；一个用户登出不影响其他用户。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-session-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');
const { issueAuthToken } = await import('./auth-tokens');
const { signSession } = await import('./crypto');

let server: Server;
let baseUrl = '';

interface Result {
  status: number;
  body: any;
  cookie: string;
}

async function request(path: string, init: RequestInit = {}, cookieValue = ''): Promise<Result> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookieValue ? { Cookie: cookieValue } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body, cookie: setCookie[0]?.split(';')[0] ?? '' };
}

async function register(email: string, phone: string): Promise<string> {
  const result = await request('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'test-password-123', phone }),
  });
  expect(result.status).toBe(201);
  expect(result.cookie).not.toBe('');
  return result.cookie;
}

function userIdOf(email: string): string {
  const row = one<{ id: string }>('SELECT id FROM users WHERE email = ?', email);
  expect(row).toBeTruthy();
  return row!.id;
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未完全释放时目录会删不掉，交给系统临时目录清理
  }
});

describe('会话吊销', () => {
  it('登出后旧 Cookie 立即 401，重新登录可用', async () => {
    const email = `logout-${Date.now()}@molan.test`;
    const cookie = await register(email, '13900001001');

    expect((await request('/auth/me', {}, cookie)).status).toBe(200);

    const logout = await request('/auth/logout', { method: 'POST' }, cookie);
    expect(logout.status).toBe(200);

    // 重放旧 Cookie：必须被 epoch 拦截
    expect((await request('/auth/me', {}, cookie)).status).toBe(401);

    // 新登录签发的 Cookie 正常
    const login = await request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'test-password-123' }),
    });
    expect(login.status).toBe(200);
    expect((await request('/auth/me', {}, login.cookie)).status).toBe(200);
  });

  it('重复登出不会报错（旧 Cookie 已失效时仍返回 ok）', async () => {
    const email = `logout-twice-${Date.now()}@molan.test`;
    const cookie = await register(email, '13900001002');

    expect((await request('/auth/logout', { method: 'POST' }, cookie)).status).toBe(200);
    expect((await request('/auth/logout', { method: 'POST' }, cookie)).status).toBe(200);
  });

  it('重置密码后旧 Cookie 立即 401，新密码可登录', async () => {
    const email = `reset-${Date.now()}@molan.test`;
    const cookie = await register(email, '13900001003');
    const token = await issueAuthToken(userIdOf(email), 'reset_password');

    const reset = await request('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password: 'new-password-456' }),
    });
    expect(reset.status).toBe(200);

    expect((await request('/auth/me', {}, cookie)).status).toBe(401);

    const login = await request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'new-password-456' }),
    });
    expect(login.status).toBe(200);
    expect((await request('/auth/me', {}, login.cookie)).status).toBe(200);
  });

  it('账号被停用后旧 Cookie 立即 401，且不能再次登录', async () => {
    const email = `disabled-${Date.now()}@molan.test`;
    const cookie = await register(email, '13900001004');
    expect((await request('/auth/me', {}, cookie)).status).toBe(200);

    exec("UPDATE users SET status = 'disabled' WHERE email = ?", email);

    expect((await request('/auth/me', {}, cookie)).status).toBe(401);

    const login = await request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'test-password-123' }),
    });
    expect(login.status).toBe(403);
    expect(login.body.error).toBe('account_disabled');
  });

  it('存量 token（无 epoch 字段）对 epoch=0 的账号仍然有效', async () => {
    const email = `legacy-${Date.now()}@molan.test`;
    await register(email, '13900001005');

    // 老版本签发的 token 没有 epoch，按 0 处理；存量账号 session_epoch 也是 0
    const legacyCookie = `molan_sid=${signSession(userIdOf(email))}`;
    expect((await request('/auth/me', {}, legacyCookie)).status).toBe(200);
  });

  it('一个用户登出不会影响另一个用户的会话', async () => {
    const emailA = `isolation-a-${Date.now()}@molan.test`;
    const emailB = `isolation-b-${Date.now()}@molan.test`;
    const cookieA = await register(emailA, '13900001006');
    const cookieB = await register(emailB, '13900001007');

    expect((await request('/auth/logout', { method: 'POST' }, cookieA)).status).toBe(200);

    expect((await request('/auth/me', {}, cookieA)).status).toBe(401);
    expect((await request('/auth/me', {}, cookieB)).status).toBe(200);
  });
});
