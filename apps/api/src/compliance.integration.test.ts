import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** 合规留痕：注册同意、/me 返回、历史账号补签与幂等。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-compliance-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');

let server: Server;
let baseUrl = '';

interface CallResult { status: number; body: any; cookie: string }

async function call(path: string, init: RequestInit = {}, cookie = ''): Promise<CallResult> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const type = response.headers.get('content-type') ?? '';
  return {
    status: response.status,
    body: type.includes('application/json') ? await response.json() : await response.text(),
    cookie: (response.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '',
  };
}

async function register(email: string, phone: string, termsAccepted?: boolean) {
  return call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password: 'password123',
      phone,
      ...(termsAccepted === undefined ? {} : { termsAccepted }),
    }),
  });
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录可能删不掉
  }
});

describe('协议同意留痕', () => {
  it('注册传 termsAccepted=true 时写入时间，/me 返回', async () => {
    const registered = await register('terms@example.com', '13900007776', true);
    expect(registered.status).toBe(201);
    expect(registered.body.termsAcceptedAt).toBeTruthy();

    const me = await call('/auth/me', {}, registered.cookie);
    expect(me.status).toBe(200);
    expect(me.body.termsAcceptedAt).toBe(registered.body.termsAcceptedAt);
    expect(me.body.aiLabelVersion).toBe('aigc-v1');
  });

  it('历史账号未传 termsAccepted 时为 null，补签后更新', async () => {
    const registered = await register('second@example.com', '13900007777');
    expect(registered.status).toBe(201);

    const before = await call('/auth/me', {}, registered.cookie);
    expect(before.body.termsAcceptedAt).toBeNull();

    const accepted = await call('/me/accept-terms', { method: 'POST' }, registered.cookie);
    expect(accepted.status).toBe(200);
    expect(accepted.body.termsAcceptedAt).toBeTruthy();

    const after = await call('/auth/me', {}, registered.cookie);
    expect(after.body.termsAcceptedAt).toBe(accepted.body.termsAcceptedAt);
  });

  it('重复补签保持首次时间戳', async () => {
    const registered = await register('idempotent@example.com', '13900007778');
    expect(registered.status).toBe(201);

    const first = await call('/me/accept-terms', { method: 'POST' }, registered.cookie);
    const second = await call('/me/accept-terms', { method: 'POST' }, registered.cookie);
    expect(second.status).toBe(200);
    expect(second.body.termsAcceptedAt).toBe(first.body.termsAcceptedAt);
  });

  it('未登录补签返回 401', async () => {
    const result = await call('/me/accept-terms', { method: 'POST' });
    expect(result.status).toBe(401);
  });
});
