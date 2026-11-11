import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * R10 回归：
 * - 300 万字上限对 TXT 也生效（旧实现只在 DOCX 分支检查）；
 * - 渲染成功之前不写 exported_at，避免导出失败仍锁死免费版重生成；
 * - 批量导出同样受总量上限约束。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-export-limits-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');

const MAX = 3_000_000;

let server: Server;
let baseUrl = '';
let seq = 0;

interface Result {
  status: number;
  body: any;
  headers: Headers;
}

async function call(path: string, init: RequestInit = {}, cookie = ''): Promise<Result> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  const result = { status: response.status, body, headers: response.headers };
  if (setCookie.length > 0) (result as Result & { cookie: string }).cookie = setCookie[0].split(';')[0];
  return result;
}

async function register(): Promise<{ userId: string; cookie: string }> {
  seq += 1;
  const email = `export-limits-${Date.now()}-${seq}@molan.test`;
  const phone = `139${String(10_000_000 + seq).slice(-8)}`;
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'test-password-123', phone }),
  });
  const body = (await response.json()) as { id: string };
  expect(response.status).toBe(201);
  const setCookie = response.headers.getSetCookie?.() ?? [];
  return { userId: body.id, cookie: setCookie[0].split(';')[0] };
}

function seedBook(userId: string, contentLength: number): string {
  seq += 1;
  const bookId = `b-export-${seq}`;
  const chapterId = `c-export-${seq}`;
  const at = new Date().toISOString();
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size,
                        words_per_chapter, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    bookId, userId, `导出测试书${seq}`, '都市', 'fanqie', '导出测试', 12, 3, 2000, at, at,
  );
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count,
                           summary, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'generated', ?, ?)`,
    chapterId, bookId, 1, 1, '第1章', 'x'.repeat(contentLength), contentLength, '摘要', at, at,
  );
  return bookId;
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
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('导出上限与留痕顺序', () => {
  it('TXT 超过 300 万字返回 413，且不写 exported_at', async () => {
    const { userId, cookie } = await register();
    const bookId = seedBook(userId, MAX + 1);

    const result = await call(`/books/${bookId}/export?format=txt`, {}, cookie);
    expect(result.status).toBe(413);
    expect(result.body.error).toBe('export_too_large');

    expect(one<{ exported_at: string | null }>('SELECT exported_at FROM books WHERE id = ?', bookId)?.exported_at)
      .toBeNull();
  });

  it('DOCX 超过上限同样 413（两条路径共用同一检查）', async () => {
    const { userId, cookie } = await register();
    const bookId = seedBook(userId, MAX + 1);

    const result = await call(`/books/${bookId}/export?format=docx`, {}, cookie);
    expect(result.status).toBe(413);
    expect(one<{ exported_at: string | null }>('SELECT exported_at FROM books WHERE id = ?', bookId)?.exported_at)
      .toBeNull();
  });

  it('正常 TXT 导出成功后才写 exported_at', async () => {
    const { userId, cookie } = await register();
    const bookId = seedBook(userId, 500);

    const result = await call(`/books/${bookId}/export?format=txt`, {}, cookie);
    expect(result.status).toBe(200);
    expect(result.headers.get('content-type')).toContain('text/plain');

    const exportedAt = one<{ exported_at: string | null }>(
      'SELECT exported_at FROM books WHERE id = ?', bookId,
    )?.exported_at;
    expect(exportedAt).toBeTruthy();
  });

  it('批量导出超过总量上限返回 413', async () => {
    const { userId, cookie } = await register();
    exec("UPDATE users SET plan = 'studio' WHERE id = ?", userId);
    const first = seedBook(userId, 1_600_000);
    const second = seedBook(userId, 1_600_000);

    const result = await call('/books/export-batch', {
      method: 'POST',
      body: JSON.stringify({ format: 'txt', bookIds: [first, second] }),
    }, cookie);

    expect(result.status).toBe(413);
    expect(result.body.error).toBe('export_too_large');
  });
});
