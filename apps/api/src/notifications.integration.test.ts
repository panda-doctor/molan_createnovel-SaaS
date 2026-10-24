import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** 通知：link 返回、单条已读、越权不可读。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-notifications-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { exec, now, one, uid } = await import('./db');

let server: Server;
let baseUrl = '';
let ownerCookie = '';
let otherCookie = '';
let notificationId = '';

interface CallResult { status: number; body: any }

async function callAs(jar: string, path: string, init: RequestInit = {}): Promise<CallResult> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(jar ? { Cookie: jar } : {}),
      ...(init.headers ?? {}),
    },
  });
  const type = response.headers.get('content-type') ?? '';
  return {
    status: response.status,
    body: type.includes('application/json') ? await response.json() : await response.text(),
  };
}

async function register(email: string, phone: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', phone }),
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  return setCookie[0]?.split(';')[0] ?? '';
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  ownerCookie = await register('notify@example.com', '13900004444');
  otherCookie = await register('notify-other@example.com', '13900005555');
  const owner = one<{ id: string }>('SELECT id FROM users WHERE email = ?', 'notify@example.com')!;

  notificationId = uid();
  exec(
    'INSERT INTO notifications (id, user_id, kind, title, body, link, read, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)',
    notificationId, owner.id, 'job', '章节已生成', '《测试书》第 1 章', '/app/chapters/chapter-1', now(),
  );
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录可能删不掉
  }
});

describe('通知', () => {
  it('列表返回站内 link', async () => {
    const result = await callAs(ownerCookie, '/me/notifications');
    expect(result.status).toBe(200);
    expect(result.body[0].link).toBe('/app/chapters/chapter-1');
    expect(result.body[0].read).toBe(0);
  });

  it('单条已读只影响当前通知', async () => {
    const result = await callAs(ownerCookie, `/me/notifications/${notificationId}/read`, { method: 'POST' });
    expect(result.status).toBe(200);

    const list = await callAs(ownerCookie, '/me/notifications');
    expect(list.body[0].read).toBe(1);
  });

  it('他人通知返回 404，且不改变状态', async () => {
    const result = await callAs(otherCookie, `/me/notifications/${notificationId}/read`, { method: 'POST' });
    expect(result.status).toBe(404);

    const list = await callAs(ownerCookie, '/me/notifications');
    expect(list.body[0].read).toBe(1);
  });
});
