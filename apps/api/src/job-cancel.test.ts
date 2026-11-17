import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P3 回归：任务取消。
 *   - 排队中：移出队列、立即 cancelled、reserved 额度释放
 *   - 运行中：abort 在飞请求、cancelled、失败明细为空、额度释放
 *   - 已结束：409 语义（cancelJob 返回 finished）
 *   - 他人任务：not_found
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-cancel-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, one, uid } = await import('./db');
const { encryptSecret } = await import('./crypto');
const { __resetQueueForTests, enqueueJob, queueSnapshot, setQueueConcurrency } = await import('./job-queue');
const { cancelJob, enqueueChapter } = await import('./generation');

const USER_ID = 'u-cancel';
const BOOK_ID = 'b-cancel';

const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
}));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitStatus(jobId: string, wanted: string[], timeoutMs = 3000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status ?? '';
    if (wanted.includes(status)) return status;
    await sleep(20);
  }
  throw new Error(`任务未进入 ${wanted.join('/')}：${jobId}`);
}

beforeAll(() => {
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, created_at)
     VALUES (?, 'cancel@example.com', '取消测试', 'hash', 'creator', 'active', '13900000012', ?)`,
    USER_ID, '2026-01-01T00:00:00.000Z',
  );
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, created_at)
     VALUES ('u-other', 'other@example.com', '旁观者', 'hash', 'creator', 'active', '13900000013', ?)`,
    '2026-01-01T00:00:00.000Z',
  );
  exec(
    `INSERT INTO api_keys (user_id, cipher, last4, provider, model, status, updated_at)
     VALUES (?, ?, '1234', 'deepseek', 'deepseek-chat', 'active', ?)`,
    USER_ID, encryptSecret('sk-cancel-test-123456'), '2026-01-01T00:00:00.000Z',
  );
});

beforeEach(() => {
  __resetQueueForTests();
  setQueueConcurrency(2);
  exec('DELETE FROM generation_logs');
  exec('DELETE FROM jobs');
  exec('DELETE FROM volumes');
  exec('DELETE FROM books');
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size,
                        words_per_chapter, status, canon_json, volumes_json, created_at, updated_at)
     VALUES (?, ?, '取消测试书', '都市', 'fanqie', '一个关于账本的故事', 6, 3, 2200, 'ready', ?, ?, ?, ?)`,
    BOOK_ID, USER_ID,
    JSON.stringify({ main_line: { overall_goal: '查清账本' }, protagonist_team: [{ id: 'C1', name: '陈默' }], invariant_rules: ['规则'] }),
    JSON.stringify({ volumes: [{ volume_index: 1, chapter_plan: { 1: '第一章任务', 2: '第二章任务', 3: '第三章任务' } }] }),
    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
  );
  // 已有蓝图：避免研究取消时又触发一次蓝图生成
  exec(
    `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status, blueprint_source)
     VALUES ('v-cancel', ?, 1, '第1卷', '', '', ?, 'planned', 'manual')`,
    BOOK_ID, JSON.stringify({ 1: '第一章任务', 2: '第二章任务', 3: '第三章任务' }),
  );
});

afterEach(() => {
  __resetQueueForTests();
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('fetch', realFetch);
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('任务取消', () => {
  it('排队中取消：移出队列、状态 cancelled、额度释放', async () => {
    setQueueConcurrency(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    enqueueJob('blocker', 0, () => gate);

    const jobId = enqueueChapter(USER_ID, BOOK_ID, 1, 1, 'new');
    expect(one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status).toBe('queued');

    expect(cancelJob(jobId, USER_ID)).toBe('pending');
    expect(one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status).toBe('cancelled');
    expect(queueSnapshot().pending.some((entry) => entry.jobId === jobId)).toBe(false);

    const log = one<{ status: string }>('SELECT status FROM generation_logs WHERE job_id = ?', jobId);
    expect(log?.status).toBe('failed');

    release();
    await sleep(50);
    // 已经被移出队列，不会再被 runner 改写成 succeeded/failed
    expect(one<{ status: string }>('SELECT status FROM jobs WHERE id = ?', jobId)?.status).toBe('cancelled');
  });

  it('运行中取消：中断请求、状态 cancelled、没有失败明细', async () => {
    const jobId = enqueueChapter(USER_ID, BOOK_ID, 1, 1, 'new');
    await waitStatus(jobId, ['running']);

    expect(cancelJob(jobId, USER_ID)).toBe('running');
    expect(await waitStatus(jobId, ['cancelled'])).toBe('cancelled');

    await sleep(50); // 给 runner 退出的时间
    const job = one<{ status: string; failures: string; error_code: string }>(
      'SELECT status, failures, error_code FROM jobs WHERE id = ?', jobId,
    );
    expect(job?.status).toBe('cancelled');
    expect(job?.error_code).toBe('cancelled');
    expect(JSON.parse(job?.failures ?? '[]')).toEqual([]);

    const log = one<{ status: string }>('SELECT status FROM generation_logs WHERE job_id = ? AND chapter_index = 1', jobId);
    expect(log?.status).toBe('failed');
  });

  it('已结束任务返回 finished，他人任务返回 not_found', async () => {
    const jobId = uid();
    exec(
      `INSERT INTO jobs (id, user_id, book_id, type, volume_index, chapter_index, status,
                         total, completed, failed, stage, message, created_at, updated_at)
       VALUES (?, ?, ?, 'chapter', 1, 1, 'succeeded', 1, 1, 0, '完成', '', ?, ?)`,
      jobId, USER_ID, BOOK_ID, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
    );
    expect(cancelJob(jobId, USER_ID)).toBe('finished');
    expect(cancelJob(jobId, 'u-other')).toBe('not_found');
  });
});
