import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** 卷蓝图：缺失卷可预创建空蓝图，章号范围仍严格校验。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-volume-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { exec, now, one, uid } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
let bookId = '';

interface CallResult { status: number; body: any }

async function call(path: string, init: RequestInit = {}): Promise<CallResult> {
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
  };
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'volume@example.com', password: 'password123', phone: '13900006666' }),
  });
  cookie = (response.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
  const user = one<{ id: string }>('SELECT id FROM users WHERE email = ?', 'volume@example.com')!;
  bookId = uid();
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, '蓝图测试', '都市', 'fanqie', '一个用于卷蓝图测试的主题', '', 'ready', 10, 3, 2000, ?, ?)`,
    bookId, user.id, now(), now(),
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

describe('卷蓝图预创建', () => {
  it('缺失卷 PATCH 时创建空蓝图并保存字段', async () => {
    const result = await call(`/books/${bookId}/volumes/1`, {
      method: 'PATCH',
      body: JSON.stringify({ title: '第一卷 · 起风', theme: '入局', chapterPlan: { '1': '主角觉醒' } }),
    });
    expect(result.status).toBe(200);

    const volume = one<{ title: string; theme: string; chapter_plan: string }>(
      'SELECT title, theme, chapter_plan FROM volumes WHERE book_id = ? AND volume_index = 1', bookId,
    );
    expect(volume?.title).toBe('第一卷 · 起风');
    expect(volume?.theme).toBe('入局');
    expect(volume?.chapter_plan).toContain('主角觉醒');
  });

  it('章号超出本卷范围返回 400', async () => {
    const result = await call(`/books/${bookId}/volumes/1`, {
      method: 'PATCH',
      body: JSON.stringify({ chapterPlan: { '99': '越界章节' } }),
    });
    expect(result.status).toBe(400);
  });

  it('卷号超过全书总卷数返回 400', async () => {
    const result = await call(`/books/${bookId}/volumes/99`, {
      method: 'PATCH',
      body: JSON.stringify({ title: '不存在的卷' }),
    });
    expect(result.status).toBe(400);
  });
});
