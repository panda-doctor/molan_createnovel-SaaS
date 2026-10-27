import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 批量导出（工作室档功能）。
 * 重点是权限边界（非工作室档必须 403）与包内容正确，而不是重复验证 zip 结构
 * （那一层已由 export/zip.test.ts 用系统解压器实测过）。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-batch-export-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';

async function call(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  return {
    status: response.status,
    body: type.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer()),
  };
}

/** 建一本带两章正文的书（直接落库，不走生成） */
async function makeBookWithChapters(title: string): Promise<string> {
  const created = await call('/books', {
    method: 'POST',
    body: JSON.stringify({
      title, genre: '都市校园·系统流', platform: 'fanqie',
      topic: '一个用于验证批量导出的校园悬疑故事，内容仅用于测试',
      totalChapters: 20, volumeSize: 5, wordsPerChapter: 2000,
    }),
  });
  expect(created.status).toBe(201);
  const bookId = created.body.id as string;
  for (const index of [1, 2]) {
    exec(
      `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, 2000, '摘要', 'generated', ?, ?)`,
      `${bookId}-c${index}`, bookId, index, `第${index}章`,
      `《${title}》第${index}章的正文内容，用于导出验证。`, new Date().toISOString(), new Date().toISOString(),
    );
  }
  return bookId;
}

beforeAll(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${(typeof address === 'object' && address ? address.port : 0)}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'batch@example.com', password: 'password1234', name: '批量导出', phone: '13911110009' }),
  });
  expect(registered.status).toBe(201);
  // 先以创作者档验证权限边界，再切工作室
  exec("UPDATE users SET plan = 'creator', trial_ends_at = NULL WHERE email = ?", 'batch@example.com');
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

describe('批量导出', () => {
  it('非工作室档返回 403，并说明这是工作室档功能', async () => {
    const rejected = await call('/books/export-batch', { method: 'POST', body: JSON.stringify({ format: 'txt' }) });
    expect(rejected.status).toBe(403);
    expect(rejected.body.error).toBe('plan_required');
    expect(String(rejected.body.message)).toContain('工作室');
  });

  it('工作室档可一次导出多本，包内含全部书目', async () => {
    exec("UPDATE users SET plan = 'studio' WHERE email = ?", 'batch@example.com');
    const first = await makeBookWithChapters('批量甲');
    const second = await makeBookWithChapters('批量乙');

    const exported = await call('/books/export-batch', { method: 'POST', body: JSON.stringify({ format: 'txt' }) });
    expect(exported.status).toBe(200);
    const zip = exported.body as Buffer;
    // zip 签名
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    // 中文文件名以 UTF-8 出现在包内
    const text = zip.toString('utf8');
    expect(text).toContain('批量甲.txt');
    expect(text).toContain('批量乙.txt');

    const row = one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM events WHERE name = 'books_exported_batch'",
    );
    expect(row?.n).toBe(1);
    expect(first).not.toBe(second);
  });

  it('bookIds 可指定子集', async () => {
    const only = await makeBookWithChapters('只导这本');
    const exported = await call('/books/export-batch', {
      method: 'POST',
      body: JSON.stringify({ format: 'txt', bookIds: [only] }),
    });
    expect(exported.status).toBe(200);
    const text = (exported.body as Buffer).toString('utf8');
    expect(text).toContain('只导这本.txt');
    expect(text).not.toContain('批量甲.txt');
  });

  it('书目不存在时返回 404 而不是空包', async () => {
    const missing = await call('/books/export-batch', {
      method: 'POST',
      body: JSON.stringify({ format: 'txt', bookIds: ['no-such-book'] }),
    });
    expect(missing.status).toBe(404);
  });

  it('非法 format 回落到 txt（不报错、不产出空包）', async () => {
    const exported = await call('/books/export-batch', {
      method: 'POST',
      body: JSON.stringify({ format: 'exe' }),
    });
    expect(exported.status).toBe(200);
    expect((exported.body as Buffer).readUInt32LE(0)).toBe(0x04034b50);
  });
});