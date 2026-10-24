import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 端到端集成测试：真实起一个 Express 实例（随机端口）+ 独立 SQLite 库，
 * 覆盖三条「损失最大」的链路 —— 生成幂等、版本回滚、导出完整性。
 *
 * 无 Key 时生成走 mock，因此不需要外部服务，也不会产生 token 费用。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-api-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

// 必须动态 import：db 模块在加载时就会按 DATABASE_PATH 打开库
const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
let bookId = '';
let chapterId = '';
let originalContent = '';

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

async function waitJob(jobId: string, timeoutMs = 30_000): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { body } = await call(`/jobs/${jobId}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`任务未在 ${timeoutMs}ms 内结束：${jobId}`);
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

// 限流桶按 IP 存在进程内，测试之间必须清零，否则用例会互相抢占配额
beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未完全释放时目录会删不掉，交给系统临时目录清理
  }
});

describe('生成 / 版本 / 导出 主链路', () => {
  it('注册后建立设定卡', async () => {
    const email = `integration-${Date.now()}@molan.test`;
    const registered = await call('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'test-password-123', phone: '13900000001' }),
    });
    expect(registered.status).toBe(201);
    // 主链路用例要验证整卷生成，切到创作者方案（免费版只能逐章）
    exec("UPDATE users SET plan = 'creator', trial_ends_at = NULL WHERE email = ?", email);

    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '集成测试书',
        genre: '都市',
        platform: 'fanqie',
        topic: '主角在旧实验楼发现一份被反复涂改的账本，追查过程中与同伴逐步接近真相',
        totalChapters: 12,
        volumeSize: 3,
        wordsPerChapter: 2000,
      }),
    });
    expect(created.status).toBe(201);
    bookId = created.body.id;

    const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
    expect(planned.status).toBe(200);
    expect(planned.body.totalVolumes).toBeGreaterThan(0);
  });

  it('整卷生成成功且章节数等于卷容量', async () => {
    const job = await call(`/books/${bookId}/generate`, {
      method: 'POST',
      body: JSON.stringify({ volumeIndex: 1 }),
    });
    expect(job.status).toBe(202);

    const finished = await waitJob(job.body.jobId);
    expect(finished.status).toBe('succeeded');
    expect(finished.failed).toBe(0);
    expect(finished.completed).toBe(finished.total);
    expect(finished.total).toBe(3);

    const detail = await call(`/books/${bookId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.chapters).toHaveLength(3);

    chapterId = detail.body.chapters[0].id;
    const chapter = await call(`/chapters/${chapterId}`);
    expect(chapter.status).toBe(200);
    expect(chapter.body.content.length).toBeGreaterThan(500);
    originalContent = chapter.body.content;
  });

  it('重复触发同一卷不会新增章节（幂等）', async () => {
    const again = await call(`/books/${bookId}/generate`, {
      method: 'POST',
      body: JSON.stringify({ volumeIndex: 1 }),
    });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('already_generated');

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.chapters).toHaveLength(3);
  });

  it('编辑产生新版本，回滚后内容与原始版本一致', async () => {
    const edited = `${originalContent}\n\n【集成测试补写】他停下脚步，回头看了一眼楼道。`;
    const saved = await call(`/chapters/${chapterId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: edited, note: '集成测试补写' }),
    });
    expect(saved.status).toBe(200);

    const versions = await call(`/chapters/${chapterId}/versions`);
    expect(versions.status).toBe(200);
    expect(versions.body.length).toBeGreaterThanOrEqual(2);

    const rolledBack = await call(`/chapters/${chapterId}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ versionNo: 1 }),
    });
    expect(rolledBack.status).toBe(200);
    expect(rolledBack.body.content).toBe(originalContent);
  });

  it('导出包含全部已生成章节且顺序正确', async () => {
    const exported = await call(`/books/${bookId}/export`);
    expect(exported.status).toBe(200);
    const text = String(exported.body);
    expect(text).toContain('第1章');
    expect(text).toContain('第3章');
    expect(text.indexOf('第1章')).toBeLessThan(text.indexOf('第3章'));
  });
});

describe('落地页留资接口', () => {
  const email = 'crm-lead@example.com';

  it('合法邮箱首次提交返回 201', async () => {
    const created = await call('/leads', {
      method: 'POST',
      body: JSON.stringify({ email, company: '示例科技', name: '王经理' }),
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ ok: true });
  });

  it('同一邮箱重复提交幂等，返回 200 且不报错', async () => {
    const again = await call('/leads', {
      method: 'POST',
      body: JSON.stringify({ email: email.toUpperCase() }),
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ok: true, duplicated: true });
  });

  it('非法邮箱返回 400', async () => {
    const invalid = await call('/leads', {
      method: 'POST',
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('invalid_input');
  });

  it('同一 IP 每分钟超过 5 次后返回 429', async () => {
    for (let i = 0; i < 5; i += 1) {
      const accepted = await call('/leads', {
        method: 'POST',
        body: JSON.stringify({ email: `burst-${i}@example.com` }),
      });
      expect(accepted.status).toBe(201);
    }

    const blocked = await call('/leads', {
      method: 'POST',
      body: JSON.stringify({ email: 'burst-overflow@example.com' }),
    });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('rate_limited');
  });
});
