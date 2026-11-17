import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const tempDir = mkdtempSync(join(tmpdir(), 'molan-book-token-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');

let server: Server;
let baseUrl = '';

interface Result<T> { status: number; body: T; cookie: string }

async function request<T>(path: string, init: RequestInit = {}, cookie = ''): Promise<Result<T>> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  return {
    status: response.status,
    body: (await response.json()) as T,
    cookie: response.headers.getSetCookie?.()[0]?.split(';')[0] ?? cookie,
  };
}

const BOOK = {
  title: '陈默的校园日常',
  genre: '女频·甜宠',
  platform: 'fanqie',
  topic: '普通高中生陈默与三位少女的校园日常，冲突来自人际关系',
  coreSetting: '',
  totalChapters: 20,
  volumeSize: 5,
  wordsPerChapter: 2200,
};

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('建书 clientToken 幂等边界', () => {
  it('同 token + 同 payload 返回旧书；同 token + 不同 payload 返回 409', async () => {
    const register = await request<{ id: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: 'token@molan.test',
        password: 'test-password-123',
        phone: '13900000031',
      }),
    });
    expect(register.status).toBe(201);
    const cookie = register.cookie;
    const clientToken = 'token-12345678';

    const first = await request<{ id: string; reused: boolean }>('/books', {
      method: 'POST',
      body: JSON.stringify({ ...BOOK, clientToken }),
    }, cookie);
    expect(first.status).toBe(201);

    const same = await request<{ id: string; reused: boolean }>('/books', {
      method: 'POST',
      body: JSON.stringify({ ...BOOK, clientToken }),
    }, cookie);
    expect(same.status).toBe(200);
    expect(same.body.id).toBe(first.body.id);
    expect(same.body.reused).toBe(true);

    const changed = await request<{ error: string }>('/books', {
      method: 'POST',
      body: JSON.stringify({ ...BOOK, title: '陈默的修仙日常', clientToken }),
    }, cookie);
    expect(changed.status).toBe(409);
    expect(changed.body.error).toBe('client_token_conflict');
  });
});
