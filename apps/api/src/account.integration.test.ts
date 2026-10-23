import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 账号生命周期集成测试：真实 Express 实例 + 独立 SQLite 库。
 * 覆盖邮箱验证、密码重置、数据导出、账号注销与请求追踪。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-account-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { issueAuthToken } = await import('./auth-tokens');
const { store } = await import('./data');

let server: Server;
let baseUrl = '';
let cookie = '';
let userId = '';

interface CallResult {
  status: number;
  body: any;
  headers: Headers;
}

async function call(path: string, init: RequestInit = {}): Promise<CallResult> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body, headers: response.headers };
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'lifecycle@example.com', password: 'password123', name: '测试作者', phone: '13900000003',
    }),
  });
  expect(registered.status).toBe(201);
  userId = registered.body.id;
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 上偶发文件占用，忽略即可 */
  }
});

describe('请求追踪与健康检查', () => {
  it('自动生成 X-Request-Id，健康检查包含数据库状态', async () => {
    const health = await call('/health');
    expect(health.status).toBe(200);
    expect(health.body.checks.db).toBe('ok');
    const requestId = health.headers.get('x-request-id');
    expect(requestId && requestId.length).toBeGreaterThan(10);
  });

  it('透传调用方合法的 requestId', async () => {
    const res = await call('/health', { headers: { 'x-request-id': 'trace-abc-123' } });
    expect(res.headers.get('x-request-id')).toBe('trace-abc-123');
  });
});

describe('邮箱验证', () => {
  it('新账号默认未验证', async () => {
    const me = await call('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.emailVerified).toBe(false);
  });

  it('验证令牌只能使用一次', async () => {
    const token = await issueAuthToken(userId, 'verify_email');

    const first = await call('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) });
    expect(first.status).toBe(200);

    const verified = await call('/auth/me');
    expect(verified.body.emailVerified).toBe(true);

    const replay = await call('/auth/verify-email', { method: 'POST', body: JSON.stringify({ token }) });
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe('invalid_token');
  });
});

describe('密码重置', () => {
  it('过期令牌被拒绝', async () => {
    const token = await issueAuthToken(userId, 'reset_password');
    await store.exec(
      "UPDATE auth_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = ? AND kind = 'reset_password'",
      userId,
    );
    const res = await call('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password: 'newpassword123' }),
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_token');
  });

  it('忘记密码对不存在的邮箱也返回 200，避免账号枚举', async () => {
    const res = await call('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email: 'nobody@example.com' }),
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('重置成功后旧密码失效、新密码可登录', async () => {
    const token = await issueAuthToken(userId, 'reset_password');
    const reset = await call('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password: 'brandnew123' }),
    });
    expect(reset.status).toBe(200);

    cookie = '';
    const oldLogin = await call('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'lifecycle@example.com', password: 'password123' }),
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await call('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'lifecycle@example.com', password: 'brandnew123' }),
    });
    expect(newLogin.status).toBe(200);
  });
});

describe('数据导出与账号注销', () => {
  it('导出为 JSON 附件，且不包含密码哈希', async () => {
    const res = await call('/me/export');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.body.schemaVersion).toBe(1);
    expect(res.body.user.email).toBe('lifecycle@example.com');
    expect(JSON.stringify(res.body)).not.toContain('password_hash');
  });

  it('注销必须提供正确密码', async () => {
    const wrong = await call('/me', { method: 'DELETE', body: JSON.stringify({ password: 'wrong-password' }) });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toBe('invalid_password');
  });

  it('注销后会话失效且用户记录被删除', async () => {
    const removed = await call('/me', { method: 'DELETE', body: JSON.stringify({ password: 'brandnew123' }) });
    expect(removed.status).toBe(200);

    const me = await call('/auth/me');
    expect(me.status).toBe(401);

    const row = await store.one<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE id = ?', userId);
    expect(Number(row?.n ?? 0)).toBe(0);
  });
});
