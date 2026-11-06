import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 定价与配额集成测试：
 * - 注册手机号唯一、试用期 14 天
 * - 免费版每天 1 章（新章与重生成合计）、导出 TXT 前每章可重生成 1 次
 * - 试用到期后停生成、保留改稿与导出
 * - 创作者每本书每天 6 章、修改/重生成不限
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-plan-limits-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec } = await import('./db');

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

async function register(email: string, phone: string): Promise<CallResult> {
  return call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password123', name: '配额测试', phone }),
  });
}

async function createBook(title: string, totalChapters = 12, volumeSize = 3): Promise<string> {
  const created = await call('/books', {
    method: 'POST',
    body: JSON.stringify({
      title,
      genre: '都市',
      platform: 'fanqie',
      topic: '一个关于旧城区连环失窃案的悬疑故事，主角在追查中发现更大的秘密',
      totalChapters,
      volumeSize,
      wordsPerChapter: 2000,
    }),
  });
  expect(created.status).toBe(201);
  return created.body.id;
}

async function planBook(bookId: string): Promise<void> {
  // 这些用例只关心配额与权限，canon 走同步路径以保持基线稳定；异步链路见 canon-job 用例
  const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
  expect(planned.status).toBe(200);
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
    // Windows 上 SQLite 连接未释放时目录会删不掉
  }
});

describe('注册与手机号唯一', () => {
  it('缺少手机号返回 400', async () => {
    const res = await call('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email: 'no-phone@example.com', password: 'password123' }),
    });
    expect(res.status).toBe(400);
  });

  it('同一手机号不能注册第二个账号', async () => {
    const first = await register('phone-owner@example.com', '13911110001');
    expect(first.status).toBe(201);

    const duplicate = await register('phone-copy@example.com', '13911110001');
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe('phone_taken');
  });

  it('注册即写入 14 天试用期', async () => {
    const res = await register('trial-clock@example.com', '13911110002');
    expect(res.status).toBe(201);

    const me = await call('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.plan).toBe('trial');
    expect(me.body.trialExpired).toBe(false);
    expect(me.body.trialDaysLeft).toBeGreaterThanOrEqual(13);
    expect(me.body.trialDaysLeft).toBeLessThanOrEqual(14);
  });
});

describe('免费版：每天 1 章、导出前可重生成 1 次', () => {
  let bookId = '';

  beforeAll(async () => {
    expect((await register('free@example.com', '13911110003')).status).toBe(201);
    bookId = await createBook('免费配额测试书', 12, 3);
    await planBook(bookId);
  });

  it('免费版禁止整卷生成', async () => {
    const res = await call(`/books/${bookId}/generate`, {
      method: 'POST',
      body: JSON.stringify({ volumeIndex: 1 }),
    });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('plan_requires_chapter');
  });

  it('生成下一章成功，同日第二次被拒绝', async () => {
    const first = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(first.status).toBe(202);
    expect(first.body.chapterIndex).toBe(1);

    const finished = await waitJob(first.body.jobId);
    expect(finished.status).toBe('succeeded');
    expect(finished.completed).toBe(1);

    const book = await call(`/books/${bookId}`);
    expect(book.body.chapters).toHaveLength(1);
    expect(book.body.quota.generatedToday).toBe(1);
    expect(book.body.quota.remainingToday).toBe(0);
    expect(book.body.quota.canGenerate).toBe(false);

    const second = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(second.status).toBe(403);
    expect(second.body.error).toBe('daily_limit');
  });

  it('生成下一章后，旧章节重生成也被每日额度拒绝', async () => {
    const book = await call(`/books/${bookId}`);
    const chapterId = book.body.chapters[0].id;

    const regen = await call(`/chapters/${chapterId}/regenerate`, { method: 'POST' });
    expect(regen.status).toBe(403);
    expect(regen.body.error).toBe('daily_limit');

    const exported = await call(`/books/${bookId}/export`);
    expect(exported.status).toBe(200);

    const withExport = await call(`/books/${bookId}`);
    expect(withExport.body.quota.exportedAt).toBeTruthy();
    expect(withExport.body.quota.freeRegenerateAllowed).toBe(false);

    // 导出检查优先于额度检查：已导出的书返回 export_locked
    const afterExport = await call(`/chapters/${chapterId}/regenerate`, { method: 'POST' });
    expect(afterExport.status).toBe(403);
    expect(afterExport.body.error).toBe('export_locked');
  });

  it('免费版最多创建 1 本书', async () => {
    const res = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '第二本书',
        genre: '都市',
        platform: 'fanqie',
        topic: '这是一段足够长度的题材说明，用于触发建书校验',
        totalChapters: 12,
        volumeSize: 3,
        wordsPerChapter: 2000,
      }),
    });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('plan_limit');
  });
});

describe('试用版：重生成占用每日额度', () => {
  let bookId = '';

  beforeAll(async () => {
    expect((await register('regen-quota@example.com', '13911110006')).status).toBe(201);
    bookId = await createBook('重生成额度测试书', 12, 3);
    await planBook(bookId);
    // 预置一个已有章节，模拟“旧章节”；此时当天还没有生成记录，额度为 1。
    const at = new Date().toISOString();
    exec(
      `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, status, created_at, updated_at)
       VALUES ('c-trial-regen', ?, 1, 1, '第1章', '旧正文', 2000, 'generated', ?, ?)`,
      bookId, at, at,
    );
  });

  it('第一次重生成成功并消耗额度，第二次被每日额度拒绝', async () => {
    const before = await call(`/books/${bookId}`);
    expect(before.body.quota.remainingToday).toBe(1);

    const first = await call('/chapters/c-trial-regen/regenerate', { method: 'POST' });
    expect(first.status).toBe(202);
    expect((await waitJob(first.body.jobId)).status).toBe('succeeded');

    const after = await call(`/books/${bookId}`);
    expect(after.body.quota.generatedToday).toBe(1);
    expect(after.body.quota.remainingToday).toBe(0);

    const second = await call('/chapters/c-trial-regen/regenerate', { method: 'POST' });
    expect(second.status).toBe(403);
    expect(second.body.error).toBe('daily_limit');
  });
});

describe('试用到期：停生成、保留改稿与导出', () => {
  let bookId = '';
  let chapterId = '';

  beforeAll(async () => {
    expect((await register('expired@example.com', '13911110004')).status).toBe(201);
    bookId = await createBook('试用到期测试书', 12, 3);
    await planBook(bookId);

    const job = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(job.status).toBe(202);
    expect((await waitJob(job.body.jobId)).status).toBe('succeeded');

    const book = await call(`/books/${bookId}`);
    chapterId = book.body.chapters[0].id;

    // 手动把试用期改成过去
    exec("UPDATE users SET trial_ends_at = '2020-01-01T00:00:00.000Z' WHERE email = ?", 'expired@example.com');
  });

  it('到期后禁止新建书籍、生成、重生成与 canon', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '到期后新书',
        genre: '都市',
        platform: 'fanqie',
        topic: '这是一段足够长度的题材说明，用于触发到期校验',
        totalChapters: 12,
        volumeSize: 3,
        wordsPerChapter: 2000,
      }),
    });
    expect(created.status).toBe(403);
    expect(created.body.error).toBe('trial_expired');

    const next = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
    expect(next.status).toBe(403);
    expect(next.body.error).toBe('trial_expired');

    const regen = await call(`/chapters/${chapterId}/regenerate`, { method: 'POST' });
    expect(regen.status).toBe(403);
    expect(regen.body.error).toBe('trial_expired');

    const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
    expect(planned.status).toBe(403);
    expect(planned.body.error).toBe('trial_expired');
  });

  it('到期后仍可手动改稿与导出 TXT', async () => {
    const chapter = await call(`/chapters/${chapterId}`);
    const saved = await call(`/chapters/${chapterId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: `${chapter.body.content}\n\n到期后的人工修订。` }),
    });
    expect(saved.status).toBe(200);

    const exported = await call(`/books/${bookId}/export`);
    expect(exported.status).toBe(200);
    expect(String(exported.body)).toContain('到期后的人工修订');
  });
});

describe('创作者：每本每天 4 章，修改不限', () => {
  let bookA = '';
  let bookB = '';
  let bookC = '';

  beforeAll(async () => {
    expect((await register('creator@example.com', '13911110005')).status).toBe(201);
    exec("UPDATE users SET plan = 'creator', trial_ends_at = NULL WHERE email = ?", 'creator@example.com');

    // 创作者每天 4 章：A 书用 3 章的卷跑整卷，再用逐章生成把当日额度打满
    bookA = await createBook('创作者书 A', 60, 3);
    bookB = await createBook('创作者书 B', 12, 5);
    bookC = await createBook('创作者书 C', 12, 5);
    await planBook(bookA);
    await planBook(bookB);
  });

  it('整卷生成 3 章后，当天只剩 1 章', async () => {
    const job = await call(`/books/${bookA}/generate`, {
      method: 'POST',
      body: JSON.stringify({ volumeIndex: 1 }),
    });
    expect(job.status).toBe(202);
    expect(job.body.plannedChapters).toBe(3);

    const finished = await waitJob(job.body.jobId);
    expect(finished.status).toBe('succeeded');
    expect(finished.completed).toBe(3);

    const detail = await call(`/books/${bookA}`);
    expect(detail.body.quota.dailyLimit).toBe(4);
    expect(detail.body.quota.generatedToday).toBe(3);
    expect(detail.body.quota.remainingToday).toBe(1);
  });

  it('再用逐章生成 1 章后，当天额度用尽', async () => {
    const next = await call(`/books/${bookA}/generate-next`, { method: 'POST' });
    expect(next.status).toBe(202);
    expect(next.body.chapterIndex).toBe(4);
    expect((await waitJob(next.body.jobId)).status).toBe('succeeded');

    const blocked = await call(`/books/${bookA}/generate-next`, { method: 'POST' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('daily_limit');
  });

  it('额度按书独立计算，B 书仍可生成', async () => {
    const next = await call(`/books/${bookB}/generate-next`, { method: 'POST' });
    expect(next.status).toBe(202);
    expect((await waitJob(next.body.jobId)).status).toBe('succeeded');

    const detailA = await call(`/books/${bookA}`);
    const detailB = await call(`/books/${bookB}`);
    expect(detailA.body.quota.generatedToday).toBe(4);
    expect(detailB.body.quota.generatedToday).toBe(1);
  });

  it('每日新章额度用尽后，付费方案仍可重生成', async () => {
    const detail = await call(`/books/${bookA}`);
    expect(detail.body.quota.remainingToday).toBe(0);
    const chapterId = detail.body.chapters[0].id;

    const regen = await call(`/chapters/${chapterId}/regenerate`, { method: 'POST' });
    expect(regen.status).toBe(202);
    expect((await waitJob(regen.body.jobId)).status).toBe('succeeded');
  });

  it('重生成不限次数', async () => {
    const detail = await call(`/books/${bookB}`);
    const chapterId = detail.body.chapters[0].id;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await call(`/chapters/${chapterId}/regenerate`, { method: 'POST' });
      expect(res.status).toBe(202);
      expect((await waitJob(res.body.jobId)).status).toBe('succeeded');
    }
  });

  it('创作者最多 3 本书', async () => {
    expect(bookC).toBeTruthy();
    const fourth = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '创作者第四本',
        genre: '都市',
        platform: 'fanqie',
        topic: '这是一段足够长度的题材说明，用于触发创作者建书上限',
        totalChapters: 12,
        volumeSize: 5,
        wordsPerChapter: 2000,
      }),
    });
    expect(fourth.status).toBe(403);
    expect(fourth.body.error).toBe('plan_limit');
  });

});
