import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 运行超时看门狗（R2）回归：`running` 且长时间未更新的任务必须被收敛为 failed，
 * 额度释放、失败码为 job_timeout；新鲜任务与 queued 任务不能被误杀。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-watchdog-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, one } = await import('./db');
const { sweepStaleRunningJobs } = await import('./job-watchdog');

let seq = 0;

function seedBook(): { userId: string; bookId: string } {
  seq += 1;
  const userId = `u-wd-${seq}`;
  const bookId = `b-wd-${seq}`;
  const at = new Date().toISOString();
  exec(
    'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    userId, `${userId}@molan.test`, '看门狗', 'not-used', at,
  );
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size,
                        words_per_chapter, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    bookId, userId, '看门狗测试书', '都市', 'fanqie', '测试主题', 12, 3, 2000, at, at,
  );
  return { userId, bookId };
}

function insertJob(input: {
  id: string; userId: string; bookId: string; status: string; updatedAt: string;
  type?: 'chapter' | 'volume'; chapterIndex?: number | null;
}): void {
  exec(
    `INSERT INTO jobs (id, user_id, book_id, type, volume_index, chapter_index, status,
                       total, completed, failed, stage, message, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.id, input.userId, input.bookId, input.type ?? 'chapter', 1, input.chapterIndex ?? 1,
    input.status, 1, 0, 0, '', '', input.updatedAt, input.updatedAt,
  );
}

function insertReservedLog(input: {
  id: string; userId: string; bookId: string; jobId: string; chapterIndex: number; kind?: 'new' | 'regen';
}): void {
  exec(
    `INSERT INTO generation_logs (id, user_id, book_id, chapter_index, kind, day, job_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved', ?)`,
    input.id, input.userId, input.bookId, input.chapterIndex, input.kind ?? 'new',
    new Date().toISOString().slice(0, 10), input.jobId, new Date().toISOString(),
  );
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

beforeEach(() => {
  // 每个用例自己播种，表之间通过外键约束关联；这里只做一次轻量清理
  exec('DELETE FROM generation_logs');
  exec('DELETE FROM jobs');
  exec('DELETE FROM books');
  exec('DELETE FROM users');
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未完全释放时目录删不掉，交给系统临时目录清理
  }
});

describe('running 超时看门狗', () => {
  it('超过阈值的 running 任务被收敛为 failed，并释放预留额度', () => {
    const { userId, bookId } = seedBook();
    insertJob({ id: 'j-stale', userId, bookId, status: 'running', updatedAt: minutesAgo(31) });
    insertReservedLog({ id: 'log-stale', userId, bookId, jobId: 'j-stale', chapterIndex: 1 });

    const swept = sweepStaleRunningJobs();

    expect(swept).toEqual(['j-stale']);
    const job = one<{ status: string; error_code: string; failures: string; error: string }>(
      'SELECT status, error_code, failures, error FROM jobs WHERE id = ?', 'j-stale',
    );
    expect(job?.status).toBe('failed');
    expect(job?.error_code).toBe('job_timeout');
    expect(job?.error).toContain('没有进度更新');
    expect(JSON.parse(job?.failures ?? '[]')).toHaveLength(1);

    const log = one<{ status: string }>('SELECT status FROM generation_logs WHERE id = ?', 'log-stale');
    expect(log?.status).toBe('failed');
  });

  it('刚更新的 running 任务不会被误杀', () => {
    const { userId, bookId } = seedBook();
    insertJob({ id: 'j-fresh', userId, bookId, status: 'running', updatedAt: minutesAgo(1) });

    expect(sweepStaleRunningJobs()).toEqual([]);
    expect(one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', 'j-fresh')?.status).toBe('running');
  });

  it('queued 任务即使很久没更新也不归看门狗管', () => {
    const { userId, bookId } = seedBook();
    insertJob({ id: 'j-queued', userId, bookId, status: 'queued', updatedAt: minutesAgo(120) });

    expect(sweepStaleRunningJobs()).toEqual([]);
    expect(one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', 'j-queued')?.status).toBe('queued');
  });

  it('整卷任务卡死时，该任务所有 reserved 章节一起释放', () => {
    const { userId, bookId } = seedBook();
    insertJob({ id: 'j-vol', userId, bookId, status: 'running', updatedAt: minutesAgo(45), type: 'volume', chapterIndex: null });
    insertReservedLog({ id: 'log-v1', userId, bookId, jobId: 'j-vol', chapterIndex: 1 });
    insertReservedLog({ id: 'log-v2', userId, bookId, jobId: 'j-vol', chapterIndex: 2 });

    expect(sweepStaleRunningJobs()).toEqual(['j-vol']);
    const rows = [1, 2].map((n) =>
      one<{ status: string }>('SELECT status FROM generation_logs WHERE id = ?', `log-v${n}`)?.status);
    expect(rows).toEqual(['failed', 'failed']);
  });
});
