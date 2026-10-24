import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 审核与 AI 标识的端到端验收：
 * - 违规输入建书返回 422 且不落库
 * - PATCH 违规主题同样被拦截
 * - 导出 TXT 含显式声明、机器可读块与响应头
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-moderation-http-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.MODERATION_PROVIDER = 'keyword';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');

let server: Server;
let baseUrl = '';
let cookie = '';

async function call(path: string, init: RequestInit = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body, headers: response.headers };
}

async function register(email: string, phone: string): Promise<void> {
  const res = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password123', name: '审核测试', phone }),
  });
  expect(res.status).toBe(201);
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

function bookBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: '审查测试书',
    genre: '都市',
    platform: 'fanqie',
    topic: '一个关于旧城区连环失窃案的悬疑故事，主角在追查中发现更大的秘密',
    totalChapters: 10,
    volumeSize: 5,
    wordsPerChapter: 1800,
    ...overrides,
  };
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
  await register('moderation@example.com', '13922229901');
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

describe('输入审核', () => {
  it('违规主题建书返回 422 且不落库', async () => {
    const res = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookBody({ topic: '这里提供毒品交易渠道，欢迎联系，内容足够长' })),
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('content_rejected');

    const list = await call('/books');
    expect(list.body).toHaveLength(0);
  });

  it('PATCH 违规主题被拦截', async () => {
    const created = await call('/books', { method: 'POST', body: JSON.stringify(bookBody()) });
    expect(created.status).toBe(201);

    const patched = await call(`/books/${created.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ topic: '改成色情内容推广，这段文本长度足够通过校验' }),
    });
    expect(patched.status).toBe(422);
    expect(patched.body.error).toBe('content_rejected');
  });
});

describe('导出标识', () => {
  it('TXT 文首/文末与响应头均包含 AI 标识', async () => {
    await register('export@example.com', '13922229902');
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookBody({ totalChapters: 10, volumeSize: 5 })),
    });
    expect(created.status).toBe(201);
    const bookId = created.body.id;

    const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
    expect(planned.status).toBe(200);

    const generated = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(generated.status).toBe(202);
    const job = await waitJob(generated.body.jobId);
    expect(job.status).toBe('succeeded');

    const exported = await call(`/books/${bookId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.body).toContain('【AI 生成声明】');
    expect(exported.body).toContain('【AI 生成信息（机器可读）】');
    expect(exported.body).toContain('AIGC-LABEL:');
    expect(exported.headers.get('x-aigc-label-version')).toBe('aigc-v1');
    expect(exported.headers.get('x-aigc-model')).toBeTruthy();

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.aiDisclosure.version).toBe('aigc-v1');
    expect(detail.body.chapters[0].aiGenerated).toBe(true);
    expect(detail.body.chapters[0].aiLabelVersion).toBe('aigc-v1');
  });
});
