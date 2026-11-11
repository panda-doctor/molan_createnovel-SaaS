import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * R3 回归：canon 任务必须走统一调度器（受并发上限与优先级约束），
 * 不写 generation_logs（不占章节额度），并且重启后能续跑或收敛。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-canon-queue-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, now, one, uid } = await import('./db');
const { __resetQueueForTests, enqueueJob, queueSnapshot, setQueueConcurrency } = await import('./job-queue');
const { enqueueCanon, resumeInterruptedCanonJobs } = await import('./canon');

let seq = 0;

function seedUser(plan = 'creator'): string {
  seq += 1;
  const id = `u-cq-${seq}`;
  exec(
    'INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, `${id}@molan.test`, 'canon 队列', 'x', plan, now(),
  );
  return id;
}

function seedBook(userId: string): string {
  seq += 1;
  const id = `b-cq-${seq}`;
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size,
                        words_per_chapter, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'planning', ?, ?)`,
    id, userId, `队列测试书${seq}`, '都市', 'fanqie', '一个关于旧城区连环失窃案的悬疑故事', 12, 5, 2000, now(), now(),
  );
  return id;
}

function insertCanonJob(
  bookId: string, userId: string, status: string, stage = '生成设定卡', resumeState: string | null = null,
): string {
  const id = uid();
  exec(
    `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed,
                       stage, message, resume_state, created_at, updated_at)
     VALUES (?, ?, ?, 'canon', 0, ?, 1, 0, 0, ?, '', ?, ?, ?)`,
    id, userId, bookId, status, stage, resumeState, now(), now(),
  );
  return id;
}

function jobRow(jobId: string): { status: string; stage: string; message: string; resume_state: string | null } {
  const row = one<{ status: string; stage: string; message: string; resume_state: string | null }>(
    'SELECT status, stage, message, resume_state FROM jobs WHERE id = ?', jobId,
  );
  expect(row).toBeTruthy();
  return row!;
}

async function waitTerminal(jobId: string, timeoutMs = 10_000): Promise<ReturnType<typeof jobRow>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = jobRow(jobId);
    if (row.status === 'succeeded' || row.status === 'failed') return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`任务未在 ${timeoutMs}ms 内结束：${jobId}`);
}

beforeEach(() => {
  __resetQueueForTests();
  setQueueConcurrency(2);
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('canon 走统一队列（R3）', () => {
  it('并发槽被占用时 canon 保持 queued，而不是插队执行', async () => {
    const userId = seedUser();
    const bookId = seedBook(userId);

    setQueueConcurrency(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    enqueueJob('blocker', 0, () => gate);

    const { jobId, reused } = enqueueCanon(userId, bookId);
    expect(reused).toBe(false);

    // 给了调度器足够的派发机会，任务仍应停在队列里
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(jobRow(jobId).status).toBe('queued');
    expect(queueSnapshot().pending.map((entry) => entry.jobId)).toContain(jobId);

    release();
    const settled = await waitTerminal(jobId);
    expect(settled.status).toBe('succeeded');

    const book = one<{ canon_json: string | null; status: string }>(
      'SELECT canon_json, status FROM books WHERE id = ?', bookId,
    );
    expect(book?.canon_json).toBeTruthy();
    expect(book?.status).toBe('ready');
  });

  it('canon 任务不写 generation_logs（不占章节额度）', async () => {
    const userId = seedUser();
    const bookId = seedBook(userId);
    const { jobId } = enqueueCanon(userId, bookId);
    await waitTerminal(jobId);

    const logs = one<{ n: number }>('SELECT COUNT(*) AS n FROM generation_logs WHERE job_id = ?', jobId);
    expect(logs?.n).toBe(0);
  });

  it('重启后未完成的 canon 会续跑，并记录阶段快照', async () => {
    const userId = seedUser();
    const bookId = seedBook(userId);
    const jobId = insertCanonJob(bookId, userId, 'running', '生成设定卡', JSON.stringify({ phase: 'generating' }));

    resumeInterruptedCanonJobs();
    const settled = await waitTerminal(jobId);
    expect(settled.status).toBe('succeeded');

    const book = one<{ canon_json: string | null }>('SELECT canon_json FROM books WHERE id = ?', bookId);
    expect(book?.canon_json).toBeTruthy();
  });

  it('canon 已落库但任务没来得及收尾：重启后收敛为 succeeded', async () => {
    const userId = seedUser();
    const bookId = seedBook(userId);
    exec("UPDATE books SET canon_json = '{\"worldview\":\"已落库\"}' WHERE id = ?", bookId);
    const jobId = insertCanonJob(bookId, userId, 'running', '写入卷结构', JSON.stringify({ phase: 'persisting' }));

    resumeInterruptedCanonJobs();
    const settled = jobRow(jobId);
    expect(settled.status).toBe('succeeded');
    expect(settled.message).toContain('收敛');
  });
});
