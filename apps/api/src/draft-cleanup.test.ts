import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 草稿清理边界：
 * - 只删 24 小时前、没有 canon、没有排队/运行中任务的 planning 书
 * - 有 canon、有活跃任务、24 小时内的书一律保留
 * - 条件删除与级联清理（volumes/chapters/jobs）
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-draft-cleanup-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { cleanupStaleDrafts, staleDraftIds, DRAFT_TTL_MS } = await import('./draft-cleanup');
const { exec, now, one, uid } = await import('./db');

const HOUR = 60 * 60 * 1000;
const base = Date.now();
const oldIso = new Date(base - DRAFT_TTL_MS - HOUR).toISOString();
const freshIso = new Date(base - 23 * HOUR).toISOString();

const userId = 'user-cleanup';

function insertBook(id: string, overrides: {
  createdAt?: string; status?: string; canon?: string | null;
} = {}): void {
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, canon_json, volumes_json, created_at, updated_at)
     VALUES (?, ?, ?, '都市', 'fanqie', '足够长的题材说明用于清理测试', '', ?, 12, 5, 2000, ?, NULL, ?, ?)`,
    id, userId, `书名-${id}`, overrides.status ?? 'planning', overrides.canon ?? null,
    overrides.createdAt ?? oldIso, now(),
  );
}

function insertJob(bookId: string, status: string, type = 'canon', volumeIndex = 0): string {
  const id = uid();
  exec(
    `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0, '', '', ?, ?)`,
    id, userId, bookId, type, volumeIndex, status, now(), now(),
  );
  return id;
}

beforeAll(() => {
  exec(
    'INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, 'cleanup@example.com', '清理测试', 'x', 'creator', now(),
  );
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('cleanupStaleDrafts', () => {
  let staleId = '';

  it('24 小时前的空草稿进入候选', () => {
    staleId = 'book-stale';
    insertBook(staleId);
    expect(staleDraftIds(base)).toContain(staleId);
  });

  it('24 小时内的草稿不删', () => {
    insertBook('book-fresh', { createdAt: freshIso });
    expect(staleDraftIds(base)).not.toContain('book-fresh');
    expect(cleanupStaleDrafts(base)).toBe(1);
    expect(one('SELECT id FROM books WHERE id = ?', 'book-fresh')).toBeTruthy();
  });

  it('已有 canon 的草稿不删', () => {
    insertBook('book-canon', { canon: '{"worldview":{}}', status: 'ready' });
    expect(staleDraftIds(base)).not.toContain('book-canon');
  });

  it('排队中/运行中的任务保护草稿', () => {
    insertBook('book-queued');
    insertJob('book-queued', 'queued');
    insertBook('book-running');
    insertJob('book-running', 'running');
    expect(staleDraftIds(base)).toEqual(expect.not.arrayContaining(['book-queued', 'book-running']));
    expect(cleanupStaleDrafts(base)).toBe(0);
    expect(one('SELECT id FROM books WHERE id = ?', 'book-queued')).toBeTruthy();
    expect(one('SELECT id FROM books WHERE id = ?', 'book-running')).toBeTruthy();
  });

  it('失败任务不阻止清理', () => {
    insertBook('book-failed');
    insertJob('book-failed', 'failed');
    expect(staleDraftIds(base)).toContain('book-failed');
  });

  it('dryRun 只统计不删除', () => {
    insertBook('book-dry');
    expect(cleanupStaleDrafts(base, true)).toBe(0);
    expect(one('SELECT id FROM books WHERE id = ?', 'book-dry')).toBeTruthy();
  });

  it('实际删除候选并级联清理子表', () => {
    insertBook('book-cascade');
    insertJob('book-cascade', 'failed');
    exec(
      `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status)
       VALUES (?, ?, 1, '第一卷', '', '', '{}', 'planned')`,
      uid(), 'book-cascade',
    );
    exec(
      `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status, created_at, updated_at)
       VALUES (?, ?, 1, 1, '第一章', '', 0, '', 'planned', ?, ?)`,
      uid(), 'book-cascade', now(), now(),
    );

    // book-failed / book-dry / book-cascade 都是候选
    expect(cleanupStaleDrafts(base)).toBe(3);
    expect(one('SELECT id FROM books WHERE id = ?', 'book-cascade')).toBeUndefined();
    expect(one('SELECT id FROM volumes WHERE book_id = ?', 'book-cascade')).toBeUndefined();
    expect(one('SELECT id FROM chapters WHERE book_id = ?', 'book-cascade')).toBeUndefined();
    expect(one('SELECT id FROM jobs WHERE book_id = ?', 'book-cascade')).toBeUndefined();
  });
});
