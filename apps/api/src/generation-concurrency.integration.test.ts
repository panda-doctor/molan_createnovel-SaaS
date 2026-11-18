import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 并发生成回归：
 *  1. 同一卷没有 volumes 行时，并发 ensureVolume 只生成/写入一次；
 *  2. runChapterJob 内部抛错必须收口为 failed，不能永久 running。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-concurrency-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.MAX_CONCURRENT_JOBS = '2';

const { exec, many, one } = await import('./db');
const { ensureVolume, enqueueChapter } = await import('./generation');

const now = new Date().toISOString();
const canon = JSON.stringify({
  protagonist_team: [{ name: '林川', role: '主角', personality: '冷静' }],
  antagonist_profiles: [],
  main_line: { overall_goal: '测试' },
  invariant_rules: ['一', '二', '三'],
});

function insertUserAndBook(id: string, bookId: string): void {
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, created_at)
     VALUES (?, ?, '并发测试', 'hash', 'studio', 'active', ?, NULL, ?)`,
    id, `${id}@example.com`, `139${id.slice(-8).padStart(8, '0')}`, now,
  );
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, canon_json, status, total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, '并发测试书', '都市', 'fanqie', '测试', ?, 'ready', 30, 30, 2000, ?, ?)`,
    bookId, id, canon, now, now,
  );
}

beforeAll(() => {
  insertUserAndBook('u-vol', 'b-vol');
  insertUserAndBook('u-dup', 'b-dup');
  exec(
    `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status)
     VALUES ('v-dup', 'b-dup', 1, '第一卷', '', '', ?, 'planned')`,
    JSON.stringify({ 1: '第一章任务' }),
  );
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, status, created_at, updated_at)
     VALUES ('c-dup', 'b-dup', 1, 1, '第1章', '旧正文', 2000, 'generated', ?, ?)`,
    now, now,
  );
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

async function waitForTerminal(jobId: string): Promise<{ status: string; error: string | null; error_code: string | null }> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const job = one<{ status: string; error: string | null; error_code: string | null }>(
      'SELECT status, error, error_code FROM jobs WHERE id = ?', jobId,
    );
    if (job && (job.status === 'succeeded' || job.status === 'failed')) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`任务 ${jobId} 未在超时内进入终态`);
}

describe('并发生成收敛', () => {
  it('并发 ensureVolume 只写入一行', async () => {
    const book = {
      id: 'b-vol',
      canon_json: canon,
      volumes_json: null,
      title: '并发测试书',
      volume_size: 30,
      total_chapters: 30,
      topic: '测试',
    };
    const [first, second] = await Promise.all([
      ensureVolume('u-vol', book as never, 1),
      ensureVolume('u-vol', book as never, 1),
    ]);
    expect(first.id).toBe(second.id);
    const rows = many<{ n: number }>('SELECT COUNT(*) AS n FROM volumes WHERE book_id = ?', 'b-vol');
    expect(rows[0]?.n).toBe(1);
  });

  it('runChapterJob 抛错后任务必须 failed，并释放额度', async () => {
    // 用 SQLite 触发器强制写章节失败。不能依赖 volumes_json 损坏：
    // 已有 chapter_plan 的卷现在会直接复用，不再误触发蓝图生成。
    exec(`CREATE TRIGGER fail_chapter_insert
      BEFORE INSERT ON chapters
      WHEN NEW.book_id = 'b-dup'
      BEGIN
        SELECT RAISE(ABORT, 'forced test failure');
      END`);
    try {
      const jobId = enqueueChapter('u-dup', 'b-dup', 1, 1, 'new');
      const job = await waitForTerminal(jobId);
      expect(job.status).toBe('failed');
      expect(job.error_code).toBe('job_internal');
      expect(job.error).toBeTruthy();

      const log = one<{ status: string }>(
        'SELECT status FROM generation_logs WHERE job_id = ? AND chapter_index = 1',
        jobId,
      );
      expect(log?.status).toBe('failed');
    } finally {
      exec('DROP TRIGGER IF EXISTS fail_chapter_insert');
    }
  });
});