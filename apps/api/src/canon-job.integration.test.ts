import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 异步 canon 与建书幂等集成测试：
 * - 同一 clientToken 重复/并发提交只产生一本书
 * - POST /books/:id/plan 默认 202，任务成功后书籍进入 ready
 * - canon 已存在返回 409；活跃任务复用同一 jobId
 * - PATCH 在 canon 前可改建书字段，canon 后只允许书名
 * - /auth/me 暴露方案限额，/jobs/:id 暴露 type 与 errorCode
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-canon-job-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, now, one, uid } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';

interface CallResult {
  status: number;
  body: any;
}

async function call(path: string, init: RequestInit = {}): Promise<CallResult> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body };
}

async function waitJob(jobId: string, timeoutMs = 20_000): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { body } = await call(`/jobs/${jobId}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`任务未在 ${timeoutMs}ms 内结束：${jobId}`);
}

async function register(email: string, phone: string): Promise<void> {
  const res = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password123', name: '设定卡测试', phone }),
  });
  expect(res.status).toBe(201);
}

async function upgrade(email: string, plan = 'creator'): Promise<void> {
  exec('UPDATE users SET plan = ?, trial_ends_at = NULL WHERE email = ?', plan, email);
}

function bookPayload(title: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title,
    genre: '都市',
    platform: 'fanqie',
    topic: '一个关于旧城区连环失窃案的悬疑故事，主角在追查中发现更大的秘密',
    totalChapters: 12,
    volumeSize: 5,
    wordsPerChapter: 2000,
    ...extra,
  };
}

function insertRunningCanonJob(bookId: string, userId: string): string {
  const id = uid();
  exec(
    `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message, created_at, updated_at)
     VALUES (?, ?, ?, 'canon', 0, 'running', 1, 0, 0, '生成设定卡', '', ?, ?)`,
    id, userId, bookId, now(), now(),
  );
  return id;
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

describe('建书幂等', () => {
  beforeAll(async () => {
    await register('idem@example.com', '13922220001');
    // 第二个用例要建第二本书；升级后不受免费版 1 本上限影响
    await upgrade('idem@example.com');
  });

  it('同一 clientToken 重复提交只创建一本，且不消耗额度', async () => {
    const payload = bookPayload('幂等测试书', { clientToken: 'token-idem-00000001' });

    const first = await call('/books', { method: 'POST', body: JSON.stringify(payload) });
    expect(first.status).toBe(201);
    expect(first.body.reused).toBe(false);

    const second = await call('/books', { method: 'POST', body: JSON.stringify(payload) });
    expect(second.status).toBe(200);
    expect(second.body.reused).toBe(true);
    expect(second.body.id).toBe(first.body.id);

    const list = await call('/books');
    expect(list.body).toHaveLength(1);
  });

  it('并发重复提交也复用同一本书', async () => {
    const payload = bookPayload('并发幂等书', { clientToken: 'token-idem-00000002' });
    const [a, b] = await Promise.all([
      call('/books', { method: 'POST', body: JSON.stringify(payload) }),
      call('/books', { method: 'POST', body: JSON.stringify(payload) }),
    ]);
    const ids = new Set([a.body.id, b.body.id]);
    expect(ids.size).toBe(1);
    expect([201, 200]).toContain(a.status);
    expect([201, 200]).toContain(b.status);

    const list = await call('/books');
    expect(list.body).toHaveLength(2);
  });
});

describe('异步生成设定卡', () => {
  let bookId = '';
  let userId = '';

  beforeAll(async () => {
    await register('canon@example.com', '13922220002');
    await upgrade('canon@example.com');
    const me = await call('/auth/me');
    userId = me.body.id;

    const created = await call('/books', { method: 'POST', body: JSON.stringify(bookPayload('异步设定卡')) });
    expect(created.status).toBe(201);
    bookId = created.body.id;
  });

  it('/plan 立即返回 202，任务成功后书籍进入 ready', async () => {
    const planned = await call(`/books/${bookId}/plan`, { method: 'POST' });
    expect(planned.status).toBe(202);
    expect(planned.body.jobId).toBeTruthy();

    const job = await waitJob(planned.body.jobId);
    expect(job.status).toBe('succeeded');
    expect(job.type).toBe('canon');
    expect(job.errorCode).toBeNull();

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.status).toBe('ready');
    expect(detail.body.canon).toBeTruthy();
    expect(detail.body.canonJob.status).toBe('succeeded');
  });

  it('canon 已存在时再次 /plan 返回 409', async () => {
    const again = await call(`/books/${bookId}/plan`, { method: 'POST' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('canon_ready');
  });

  it('canon 后只允许改书名', async () => {
    const titleOnly = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: '改名后的书' }),
    });
    expect(titleOnly.status).toBe(200);

    const locked = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({ topic: '这是一段试图在 canon 之后修改主题的文本' }),
    });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toBe('canon_locked');
  });

  it('活跃 canon 任务复用同一 jobId，并阻止编辑', async () => {
    const created = await call('/books', { method: 'POST', body: JSON.stringify(bookPayload('复用任务书')) });
    const id = created.body.id;
    const jobId = insertRunningCanonJob(id, userId);

    const planned = await call(`/books/${id}/plan`, { method: 'POST' });
    expect(planned.status).toBe(202);
    expect(planned.body.jobId).toBe(jobId);
    expect(planned.body.reused).toBe(true);

    const blocked = await call(`/books/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ topic: '任务运行中修改主题应当被拒绝，需要等待完成' }),
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe('canon_running');

    exec("UPDATE jobs SET status = 'failed' WHERE id = ?", jobId);
  });
});

describe('canon 前的回退编辑', () => {
  let bookId = '';

  beforeAll(async () => {
    await register('edit@example.com', '13922220003');
    await upgrade('edit@example.com');
    const created = await call('/books', { method: 'POST', body: JSON.stringify(bookPayload('回退编辑书')) });
    bookId = created.body.id;
  });

  it('允许修改建书字段并持久化', async () => {
    const res = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        title: '回退后的书名',
        genre: '悬疑',
        totalChapters: 30,
        volumeSize: 10,
        wordsPerChapter: 2400,
      }),
    });
    expect(res.status).toBe(200);

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.title).toBe('回退后的书名');
    expect(detail.body.genre).toBe('悬疑');
    expect(detail.body.totalChapters).toBe(30);
    expect(detail.body.volumeSize).toBe(10);
    expect(detail.body.wordsPerChapter).toBe(2400);
  });

  it('越界字段返回 400 与字段定位', async () => {
    const res = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({ totalChapters: 3 }),
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_input');
    expect(Array.isArray(res.body.fields)).toBe(true);
  });
});

describe('任务与限额契约', () => {
  it('/auth/me 返回方案限额', async () => {
    await register('limits@example.com', '13922220004');
    const trial = await call('/auth/me');
    expect(trial.body.limits).toEqual({ books: 1, volumeSize: 3, chaptersPerDay: 1 });

    await upgrade('limits@example.com');
    const creator = await call('/auth/me');
    // 与 apps/api/src/plans.ts 的 PLAN_LIMITS 同步：售卖文案由它派生，这里锁死执法口径
    expect(creator.body.limits).toEqual({ books: 3, volumeSize: 18, chaptersPerDay: 4 });
  });

  it('/jobs/:id 返回 type 与 errorCode', async () => {
    const me = await call('/auth/me');
    const created = await call('/books', { method: 'POST', body: JSON.stringify(bookPayload('失败码任务书')) });
    const bookId = created.body.id;
    const jobId = uid();
    exec(
      `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed,
        stage, message, error, error_code, created_at, updated_at)
       VALUES (?, ?, ?, 'canon', 0, 'failed', 1, 0, 0, '失败', '', '超时', 'llm_timeout', ?, ?)`,
      jobId, me.body.id, bookId, now(), now(),
    );

    const job = await call(`/jobs/${jobId}`);
    expect(job.status).toBe(200);
    expect(job.body.type).toBe('canon');
    expect(job.body.errorCode).toBe('llm_timeout');

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.canonJob.errorCode).toBe('llm_timeout');

    const failed = one<{ error_code: string }>('SELECT error_code FROM jobs WHERE id = ?', jobId);
    expect(failed?.error_code).toBe('llm_timeout');
  });
});
