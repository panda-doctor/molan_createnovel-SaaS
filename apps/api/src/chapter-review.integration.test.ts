import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** 章节打回/批准：状态、原因、归属校验。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-review-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { exec, now, one, uid } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
let chapterId = '';
let otherCookie = '';
let otherChapterId = '';

interface CallResult { status: number; body: any }

async function call(path: string, init: RequestInit = {}, jar = cookie): Promise<CallResult> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(jar ? { Cookie: jar } : {}),
      ...(init.headers ?? {}),
    },
  });
  const jarCookie = response.headers.getSetCookie?.() ?? [];
  if (jarCookie.length > 0 && jar === '') jar = jarCookie[0].split(';')[0];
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

function seedChapter(userId: string, index: number): { bookId: string; chapterId: string } {
  const bookId = uid();
  const chapter = uid();
  const timestamp = now();
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, ?, '都市', 'fanqie', '一个用于打回测试的主题', '', 'ready', 10, 3, 2000, ?, ?)`,
    bookId, userId, `测试书 ${index}`, timestamp, timestamp,
  );
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary,
      status, rounds, created_at, updated_at)
     VALUES (?, ?, 1, ?, ?, ?, 20, '', 'generated', 1, ?, ?)`,
    chapter, bookId, index, `第 ${index} 章`, '这是一段用于审稿测试的正文。', timestamp, timestamp,
  );
  return { bookId, chapterId: chapter };
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  cookie = await register('review@example.com', '13900002222');
  const me = one<{ id: string }>('SELECT id FROM users WHERE email = ?', 'review@example.com')!;
  chapterId = seedChapter(me.id, 1).chapterId;

  otherCookie = await register('other-review@example.com', '13900003333');
  const other = one<{ id: string }>('SELECT id FROM users WHERE email = ?', 'other-review@example.com')!;
  otherChapterId = seedChapter(other.id, 1).chapterId;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录可能删不掉
  }
});

describe('章节打回与批准', () => {
  it('打回后进入待复审并保存原因', async () => {
    const result = await call(`/chapters/${chapterId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: '第 3 段视角漂移，请统一到主角视角' }),
    });
    expect(result.status).toBe(200);
    expect(result.body.status).toBe('needs_review');

    const detail = await call(`/chapters/${chapterId}`);
    expect(detail.body.status).toBe('needs_review');
    expect(detail.body.reviewNote).toContain('视角漂移');
  });

  it('批准后状态为 approved 且清空打回原因', async () => {
    const result = await call(`/chapters/${chapterId}/approve`, { method: 'POST' });
    expect(result.status).toBe(200);
    expect(result.body.status).toBe('approved');

    const detail = await call(`/chapters/${chapterId}`);
    expect(detail.body.status).toBe('approved');
    expect(detail.body.reviewNote).toBe('');
  });

  it('打回原因超过 300 字返回 400', async () => {
    const result = await call(`/chapters/${chapterId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'x'.repeat(301) }),
    });
    expect(result.status).toBe(400);
  });

  it('不能打回他人的章节', async () => {
    const result = await call(`/chapters/${otherChapterId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: '越权' }),
    }, cookie);
    expect(result.status).toBe(404);

    const otherDetail = await call(`/chapters/${otherChapterId}`, {}, otherCookie);
    expect(otherDetail.body.status).toBe('generated');
  });
});
