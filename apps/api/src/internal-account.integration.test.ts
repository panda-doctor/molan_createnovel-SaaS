import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 内部无限制账号（unlimited=1）集成验收：
 * - 试用已过期仍可登录/建书/生成
 * - 书数与每卷章数不受方案限制
 * - 普通用户限额不变
 * - 内部账号不能下单
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-internal-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');
const { quotaFor } = await import('./quotas');

let server: Server;
let baseUrl = '';

interface CallResult {
  status: number;
  body: any;
  cookie: string;
}

async function request(path: string, init: RequestInit = {}, cookieValue = ''): Promise<CallResult> {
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
  return {
    status: response.status,
    body: type.includes('application/json') ? await response.json() : await response.text(),
    cookie: setCookie[0]?.split(';')[0] ?? cookieValue,
  };
}

let phoneSeq = 0;

async function register(email: string): Promise<{ id: string; cookie: string }> {
  phoneSeq += 1;
  const result = await request('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password: 'test-password-123',
      phone: `139${String(10_000_000 + phoneSeq).slice(-8)}`,
    }),
  });
  expect(result.status).toBe(201);
  return { id: result.body.id, cookie: result.cookie };
}

function makeInternal(userId: string): void {
  exec(
    `UPDATE users
        SET account_kind = 'super', unlimited = 1, plan = 'trial', status = 'active',
            trial_ends_at = '2000-01-01T00:00:00.000Z'
      WHERE id = ?`,
    userId,
  );
}

const bookPayload = {
  title: '内部测试书',
  genre: '都市',
  platform: 'fanqie',
  topic: '一个用于内部测试的完整故事，主角逐步接近真相',
  totalChapters: 60,
  volumeSize: 30,
  wordsPerChapter: 2200,
};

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
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('内部无限制账号', () => {
  let internalCookie = '';
  let internalId = '';

  beforeAll(async () => {
    const user = await register('internal@molan.test');
    internalId = user.id;
    internalCookie = user.cookie;
    makeInternal(user.id);
  });

  it('/auth/me 返回 unlimited 与内部限额，试用过期不再拦截', async () => {
    const me = await request('/auth/me', {}, internalCookie);
    expect(me.status).toBe(200);
    expect(me.body.unlimited).toBe(true);
    expect(me.body.accountKind).toBe('super');
    expect(me.body.plan).toBe('trial');
    expect(me.body.trialExpired).toBe(false);
    expect(me.body.limits).toEqual({ books: 9999, volumeSize: 30, chaptersPerDay: null });
  });

  it('可创建超过试用书数上限，并按 30 章/卷建书', async () => {
    const first = await request('/books', { method: 'POST', body: JSON.stringify(bookPayload) }, internalCookie);
    expect(first.status).toBe(201);
    const row = one<{ volume_size: number }>('SELECT volume_size FROM books WHERE id = ?', first.body.id);
    expect(row?.volume_size).toBe(30);

    const second = await request('/books', { method: 'POST', body: JSON.stringify({ ...bookPayload, title: '内部测试书二' }) }, internalCookie);
    expect(second.status).toBe(201);

    const detail = await request(`/books/${first.body.id}`, {}, internalCookie);
    expect(detail.body.quota.dailyLimit).toBeNull();
    expect(detail.body.quota.canGenerate).toBe(true);
    expect(detail.body.quota.remainingToday).toBeNull();
  });

  it('quotaFor 对内部账号返回不限额度', () => {
    const book = one<{ id: string }>('SELECT id FROM books WHERE user_id = ? LIMIT 1', internalId);
    expect(book).toBeTruthy();
    expect(quotaFor(internalId, book!.id, 'trial', true)).toMatchObject({
      limit: null, remaining: null,
    });
  });

  it('批量导出按工作室功能放行（不再是 plan_required）', async () => {
    const result = await request('/books/export-batch', {
      method: 'POST',
      body: JSON.stringify({ format: 'txt' }),
    }, internalCookie);
    expect(result.status).not.toBe(403);
  });

  it('内部账号在下单接口被拒绝，避免误付款', async () => {
    const result = await request('/billing/orders', {
      method: 'POST',
      body: JSON.stringify({ plan: 'creator', months: 1 }),
    }, internalCookie);
    expect(result.status).toBe(403);
    expect(result.body.error).toBe('unlimited_account');
  });

  it('普通试用用户仍受 1 本书限制', async () => {
    const normal = await register('normal@molan.test');
    const first = await request('/books', {
      method: 'POST',
      body: JSON.stringify({ ...bookPayload, title: '普通试用书', volumeSize: 30 }),
    }, normal.cookie);
    expect(first.status).toBe(201);

    const second = await request('/books', {
      method: 'POST',
      body: JSON.stringify({ ...bookPayload, title: '普通试用书二' }),
    }, normal.cookie);
    expect(second.status).toBe(403);
    expect(second.body.error).toBe('plan_limit');
  });
});
