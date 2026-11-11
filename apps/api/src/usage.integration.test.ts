import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * P1-A 用量接口：
 * - /me/usage 汇总总量、按模型、按书；
 * - /books/:id/usage 汇总单本并按章拆分；
 * - 未知模型只计 token（unpricedCalls），历史行计 legacyCalls，不伪造费用；
 * - 默认近 30 天，可用 from/to 扩大区间。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-usage-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, now, one, uid } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
let otherCookie = '';
let userId = '';
let bookId = '';
let jobA = '';
let jobB = '';

interface Result {
  status: number;
  body: any;
}

async function call(path: string, init: RequestInit = {}, withCookie = cookie): Promise<Result> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(withCookie ? { Cookie: withCookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0 && withCookie === '') cookie = setCookie[0].split(';')[0];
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
    body: JSON.stringify({ email, password: 'test-password-123', phone }),
  });
  expect(response.status).toBe(201);
  return (response.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

function insertCall(input: {
  jobId: string; chapterIndex: number | null; provider: string | null; model: string;
  promptTokens: number | null; completionTokens: number | null; costMicros: number | null;
  estimated?: number; createdAt?: string;
}): void {
  exec(
    `INSERT INTO llm_calls (id, user_id, job_id, chapter_index, model, provider, prompt_chars,
                            completion_chars, prompt_tokens, completion_tokens, cost_micros,
                            usage_estimated, latency_ms, ok, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, 100, 1, ?)`,
    uid(), userId, input.jobId, input.chapterIndex, input.model, input.provider,
    input.promptTokens, input.completionTokens, input.costMicros, input.estimated ?? 0,
    input.createdAt ?? now(),
  );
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

describe('用量与费用接口', () => {
  beforeAll(async () => {
    cookie = await register('usage@molan.test', '13933330001');
    const me = await call('/auth/me');
    userId = me.body.id;
    // 绕过试用 1 本上限，方便建书
    exec("UPDATE users SET plan = 'creator' WHERE id = ?", userId);

    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '用量测试书', genre: '都市', platform: 'fanqie', topic: '一个用于测试用量统计的故事',
        totalChapters: 12, volumeSize: 3, wordsPerChapter: 2000,
      }),
    });
    expect(created.status).toBe(201);
    bookId = created.body.id;

    jobA = uid();
    jobB = uid();
    for (const jobId of [jobA, jobB]) {
      exec(
        `INSERT INTO jobs (id, user_id, book_id, type, volume_index, chapter_index, status,
                           total, completed, failed, stage, message, created_at, updated_at)
         VALUES (?, ?, ?, 'chapter', 1, 1, 'succeeded', 1, 1, 0, '完成', '', ?, ?)`,
        jobId, userId, bookId, now(), now(),
      );
    }

    // 1) 有精确 usage 的调用
    insertCall({
      jobId: jobA, chapterIndex: 1, provider: 'deepseek', model: 'deepseek-chat',
      promptTokens: 1000, completionTokens: 500, costMicros: 6000,
    });
    // 2) 未知模型：有 token，没有费用
    insertCall({
      jobId: jobA, chapterIndex: 2, provider: 'acme', model: 'mystery',
      promptTokens: 100, completionTokens: 50, costMicros: null,
    });
    // 3) 历史行：没有 token / 费用
    insertCall({
      jobId: jobB, chapterIndex: 1, provider: null, model: 'deepseek-chat',
      promptTokens: null, completionTokens: null, costMicros: null,
    });
    // 4) 40 天前的调用：默认 30 天窗口不应包含
    insertCall({
      jobId: jobB, chapterIndex: 1, provider: 'deepseek', model: 'deepseek-chat',
      promptTokens: 9, completionTokens: 9, costMicros: 999,
      createdAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
    });
  });

  it('/me/usage 汇总 token、费用与异常计数', async () => {
    const res = await call('/me/usage');
    expect(res.status).toBe(200);

    expect(res.body.totals).toMatchObject({
      calls: 3,
      promptTokens: 1100,
      completionTokens: 550,
      costMicros: 6000,
      unpricedCalls: 1,
      legacyCalls: 1,
    });
    expect(res.body.pricingVersion).toBe(1);
    expect(res.body.note).toContain('估算');

    const deepseek = res.body.byModel.find(
      (row: any) => row.provider === 'deepseek' && row.model === 'deepseek-chat',
    );
    expect(deepseek).toMatchObject({ calls: 1, promptTokens: 1000, costMicros: 6000, legacyCalls: 0 });
    // 历史行没有 provider，单独成组；不计费但计入 legacyCalls
    const legacyGroup = res.body.byModel.find(
      (row: any) => row.provider === null && row.model === 'deepseek-chat',
    );
    expect(legacyGroup).toMatchObject({ calls: 1, legacyCalls: 1, costMicros: 0 });
    const mystery = res.body.byModel.find((row: any) => row.model === 'mystery');
    expect(mystery).toMatchObject({ calls: 1, unpricedCalls: 1, costMicros: 0 });

    expect(res.body.byBook).toHaveLength(1);
    expect(res.body.byBook[0]).toMatchObject({ bookId, title: '用量测试书', calls: 3, costMicros: 6000 });
  });

  it('/me/usage 支持 from/to 扩大区间', async () => {
    const from = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const res = await call(`/me/usage?from=${encodeURIComponent(from)}`);
    expect(res.status).toBe(200);
    expect(res.body.totals.calls).toBe(4);
    expect(res.body.totals.costMicros).toBe(6999);
  });

  it('/books/:id/usage 按章拆分，NULL 章号单独一组', async () => {
    const res = await call(`/books/${bookId}/usage`);
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ calls: 3, costMicros: 6000 });
    expect(res.body.byChapter).toHaveLength(2);
    expect(res.body.byChapter[0]).toMatchObject({ chapterIndex: 1, calls: 2, costMicros: 6000, legacyCalls: 1 });
    expect(res.body.byChapter[1]).toMatchObject({ chapterIndex: 2, calls: 1, unpricedCalls: 1 });
  });

  it('他人不能读取本书用量', async () => {
    otherCookie = await register('usage-other@molan.test', '13933330002');
    const res = await call(`/books/${bookId}/usage`, {}, otherCookie);
    expect(res.status).toBe(404);
  });

  it('无效 from/to 回落到默认 30 天窗口', async () => {
    const res = await call('/me/usage?from=not-a-date&to=also-bad');
    expect(res.status).toBe(200);
    expect(res.body.totals.calls).toBe(3);
  });
});
