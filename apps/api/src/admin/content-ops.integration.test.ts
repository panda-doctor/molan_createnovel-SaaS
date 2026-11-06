import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 后台内容/生成排障：审核日志只读、任务列表与详情、失败章节重试。
 * 重点：不泄露原文、权限边界、重试只补失败章节并写审计。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-ops-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.ADMIN_LOGIN_RATE_MAX = '100';

const { createApp } = await import('../app');
const { __resetRateLimit } = await import('../rate-limit');
const { __resetQueueForTests } = await import('../job-queue');
const { exec, now, one } = await import('../db');
const { hashPassword } = await import('../crypto');

let server: Server;
let baseUrl = '';

const PASSWORD = 'admin-password-123';
const ADMIN_HASH = hashPassword(PASSWORD);

interface ApiResult<T> { status: number; body: T; setCookie: string }
interface ProfileBody { profile: { id: string; role: string; mustChangePassword: boolean } }

interface ModerationItem {
  id: string;
  userId: string;
  userEmail: string;
  chapterId: string | null;
  jobId: string | null;
  scene: string;
  provider: string;
  decision: string;
  categories: string[];
  textHash: string;
  latencyMs: number;
  degraded: boolean;
  createdAt: string;
}

interface JobItem {
  id: string;
  userId: string;
  userEmail: string;
  bookId: string;
  bookTitle: string;
  type: string;
  volumeIndex: number;
  chapterIndex: number | null;
  status: string;
  total: number;
  completed: number;
  failed: number;
  stage: string;
  errorCode: string | null;
  failures: Array<{ chapterIndex: number | null; message: string; at: string }>;
  createdAt: string;
}

async function call<T>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(options.cookie ? { Cookie: options.cookie } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const setCookie = response.headers.getSetCookie?.()[0] ?? '';
  return { status: response.status, body: (await response.json()) as T, setCookie };
}

const cookieOf = (setCookie: string): string => setCookie.split(';')[0] ?? '';

async function login(email: string): Promise<string> {
  const result = await call<ProfileBody>('POST', '/api/admin/auth/login', {
    body: { email, password: PASSWORD },
  });
  return cookieOf(result.setCookie);
}

function seed(): void {
  __resetRateLimit();
  __resetQueueForTests();
  exec('DELETE FROM generation_logs');
  exec('DELETE FROM jobs');
  exec('DELETE FROM chapters');
  exec('DELETE FROM volumes');
  exec('DELETE FROM moderation_logs');
  exec('DELETE FROM books');
  exec('DELETE FROM admin_audit_logs');
  exec('DELETE FROM admin_users');
  exec('DELETE FROM users');

  for (const [id, email, role] of [
    ['adm-root', 'root@molan.app', 'super_admin'],
    ['adm-ops', 'ops@molan.app', 'ops'],
    ['adm-support', 'support@molan.app', 'support'],
    ['adm-finance', 'finance@molan.app', 'finance'],
  ] as const) {
    exec(
      `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, must_change_password, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', 0, 0, NULL, ?)`,
      id, email, email.split('@')[0], ADMIN_HASH, role, now(),
    );
  }

  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, plan_expires_at, created_at)
     VALUES ('u-ops', 'author@example.com', '作者', ?, 'creator', 'active', NULL, NULL, NULL, ?)`,
    ADMIN_HASH, now(),
  );
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES ('b-ops', 'u-ops', '测试书', '都市', 'fanqie', '测试', 30, 30, 2000, ?, ?)`,
    now(), now(),
  );

  const insertJob = `INSERT INTO jobs
    (id, user_id, book_id, type, volume_index, chapter_index, status, total, completed, failed,
     stage, message, error, error_code, failures, created_at, updated_at)
    VALUES (?, 'u-ops', 'b-ops', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  exec(insertJob, 'j-vol-failed', 'volume', 1, null, 'failed', 2, 0, 2,
    '失败', '', 'LLM 超时', 'llm_timeout',
    JSON.stringify([
      { chapterIndex: 2, message: 'LLM 超时', at: '2026-10-30T10:00:00.000Z' },
      { chapterIndex: 2, message: '重试后仍超时', at: '2026-10-30T10:01:00.000Z' },
      { chapterIndex: null, message: '整卷收尾失败', at: '2026-10-30T10:02:00.000Z' },
    ]),
    '2026-10-30T09:59:00.000Z', '2026-10-30T10:02:00.000Z');
  exec(insertJob, 'j-chapter-failed', 'chapter', 1, 3, 'failed', 1, 0, 1,
    '失败', '', '内容被拦截', 'moderation_blocked',
    JSON.stringify([{ chapterIndex: 3, message: '内容被拦截', at: '2026-10-30T10:00:00.000Z' }]),
    '2026-10-30T09:58:00.000Z', '2026-10-30T10:00:00.000Z');
  exec(insertJob, 'j-running', 'volume', 1, null, 'running', 2, 1, 0,
    '写第 2 章', '', null, null, '[]',
    '2026-10-30T09:57:00.000Z', '2026-10-30T10:00:00.000Z');
  exec(insertJob, 'j-canon-failed', 'canon', 0, null, 'failed', 1, 0, 1,
    '失败', '', 'canon 非法', 'canon_invalid', '[]',
    '2026-10-30T09:56:00.000Z', '2026-10-30T09:56:00.000Z');
  exec(insertJob, 'j-no-failures', 'volume', 1, null, 'failed', 2, 0, 2,
    '失败', '', '未知错误', 'llm_unknown', '[]',
    '2026-10-30T09:55:00.000Z', '2026-10-30T09:55:00.000Z');

  exec(
    `INSERT INTO moderation_logs
       (id, user_id, chapter_id, job_id, scene, provider, decision, categories, text_hash, latency_ms, degraded, created_at)
     VALUES ('ml-1', 'u-ops', 'ch-1', 'j-vol-failed', 'chapter_output', 'aliyun', 'block',
             '["violence"]', 'hash-1', 12, 0, '2026-10-30T10:01:00.000Z')`,
  );
  exec(
    `INSERT INTO moderation_logs
       (id, user_id, chapter_id, job_id, scene, provider, decision, categories, text_hash, latency_ms, degraded, created_at)
     VALUES ('ml-2', 'u-ops', NULL, NULL, 'book_input', 'keyword', 'review',
             '["politics"]', 'hash-2', 3, 1, '2026-10-30T10:00:00.000Z')`,
  );
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  __resetQueueForTests();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

beforeEach(seed);

describe('审核日志', () => {
  it('ops 可读，返回哈希/分类/章节上下文，不返回原文；支持过滤', async () => {
    const cookie = await login('ops@molan.app');
    const list = await call<{ items: ModerationItem[]; total: number }>(
      'GET', '/api/admin/moderation', { cookie },
    );

    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(list.body.items[0]).toMatchObject({
      id: 'ml-1',
      userEmail: 'author@example.com',
      chapterId: 'ch-1',
      jobId: 'j-vol-failed',
      decision: 'block',
      categories: ['violence'],
      degraded: false,
    });
    expect(list.body.items[0].textHash).toBe('hash-1');
    expect(JSON.stringify(list.body)).not.toContain('原文');

    const filtered = await call<{ items: ModerationItem[]; total: number }>(
      'GET', '/api/admin/moderation?chapterId=ch-1&decision=block', { cookie },
    );
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.items[0].id).toBe('ml-1');

    const degraded = await call<{ items: ModerationItem[]; total: number }>(
      'GET', '/api/admin/moderation?degraded=true', { cookie },
    );
    expect(degraded.body.total).toBe(1);
    expect(degraded.body.items[0].id).toBe('ml-2');
  });

  it('support / finance 无 moderation:read，返回 403', async () => {
    for (const email of ['support@molan.app', 'finance@molan.app']) {
      const cookie = await login(email);
      expect((await call('GET', '/api/admin/moderation', { cookie })).status).toBe(403);
    }
  });
});

describe('生成任务', () => {
  it('ops 可读列表/详情；失败明细被解析；支持过滤；财务 403', async () => {
    const cookie = await login('ops@molan.app');
    const list = await call<{ items: JobItem[]; total: number }>('GET', '/api/admin/jobs', { cookie });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(5);

    const failed = await call<{ items: JobItem[]; total: number }>('GET', '/api/admin/jobs?status=failed', { cookie });
    expect(failed.body.total).toBe(4);

    const volumes = await call<{ items: JobItem[]; total: number }>('GET', '/api/admin/jobs?type=volume', { cookie });
    expect(volumes.body.total).toBe(3);

    const detail = await call<JobItem>('GET', '/api/admin/jobs/j-vol-failed', { cookie });
    expect(detail.status).toBe(200);
    expect(detail.body.bookTitle).toBe('测试书');
    expect(detail.body.failures).toHaveLength(3);
    expect(detail.body.failures[0]).toMatchObject({ chapterIndex: 2, message: 'LLM 超时' });

    const finance = await login('finance@molan.app');
    expect((await call('GET', '/api/admin/jobs', { cookie: finance })).status).toBe(403);
  });

  it('重试边界：仅 failed 的 volume/chapter、必须有章节失败明细；support 403', async () => {
    const ops = await login('ops@molan.app');

    expect((await call('POST', '/api/admin/jobs/j-running/retry', { cookie: ops })).status).toBe(409);
    expect((await call('POST', '/api/admin/jobs/j-canon-failed/retry', { cookie: ops })).status).toBe(400);
    expect((await call('POST', '/api/admin/jobs/j-no-failures/retry', { cookie: ops })).status).toBe(409);
    expect((await call('POST', '/api/admin/jobs/j-nope/retry', { cookie: ops })).status).toBe(404);

    const support = await login('support@molan.app');
    expect((await call('POST', '/api/admin/jobs/j-vol-failed/retry', { cookie: support })).status).toBe(403);
  });

  it('重试只补唯一失败章节：入队 chapter 任务并写审计', async () => {
    const cookie = await login('ops@molan.app');
    const retry = await call<{ ok: boolean; jobId: string; retried: Array<{ chapterIndex: number; jobId: string }> }>(
      'POST', '/api/admin/jobs/j-vol-failed/retry', {
        cookie, body: { reason: '用户反馈第 2 章失败' },
      },
    );

    expect(retry.status).toBe(200);
    expect(retry.body.jobId).toBe('j-vol-failed');
    // 两个 chapterIndex=2 去重；null 被忽略
    expect(retry.body.retried).toHaveLength(1);
    expect(retry.body.retried[0].chapterIndex).toBe(2);

    const queued = one<{ id: string; type: string; chapter_index: number; user_id: string }>(
      'SELECT id, type, chapter_index, user_id FROM jobs WHERE id = ?',
      retry.body.retried[0].jobId,
    );
    expect(queued).toMatchObject({ type: 'chapter', chapter_index: 2, user_id: 'u-ops' });

    const audit = one<{ action: string; target_type: string; target_id: string; reason: string }>(
      `SELECT action, target_type, target_id, reason
       FROM admin_audit_logs WHERE action = 'job.retry'`,
    );
    expect(audit).toMatchObject({
      action: 'job.retry',
      target_type: 'generation',
      target_id: 'j-vol-failed',
      reason: '用户反馈第 2 章失败',
    });
  });
});