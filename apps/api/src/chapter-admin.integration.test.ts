import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 章节运维集成测试：删除章节、单章重生成、设定卡编辑、卷蓝图编辑。
 * 无 Key 时生成走 mock，因此不依赖外部服务，也不产生 token 费用。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-chapter-admin-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, uid } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
let bookId = '';
let chapterId = '';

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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`任务未在 ${timeoutMs}ms 内结束：${jobId}`);
}

async function chapterAt(chapterIndex: number): Promise<Record<string, any>> {
  const book = await call(`/books/${bookId}`);
  const item = book.body.chapters.find((chapter: Record<string, any>) => chapter.chapterIndex === chapterIndex);
  if (!item) throw new Error(`第 ${chapterIndex} 章不存在，无法继续测试`);
  const detail = await call(`/chapters/${item.id}`);
  return detail.body;
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'chapter-admin@example.com', password: 'password123', name: '测试作者', phone: '13900000002',
    }),
  });
  expect(registered.status).toBe(201);
  // 本文件覆盖整卷能力，切到创作者方案；免费版逐章规则由 plan-limits 用例覆盖
  exec("UPDATE users SET plan = 'creator', trial_ends_at = NULL WHERE email = ?", 'chapter-admin@example.com');

  const created = await call('/books', {
    method: 'POST',
    body: JSON.stringify({
      title: '章节运维测试书',
      genre: '都市',
      platform: 'fanqie',
      topic: '一个关于校园灰色产业链的悬疑故事',
      totalChapters: 60,
      volumeSize: 5,
      wordsPerChapter: 2000,
    }),
  });
  expect(created.status).toBe(201);
  bookId = created.body.id;

  const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
  expect(planned.status).toBe(200);

  const generated = await call(`/books/${bookId}/generate`, {
    method: 'POST',
    body: JSON.stringify({ volumeIndex: 1 }),
  });
  expect(generated.status).toBe(202);
  const job = await waitJob(generated.body.jobId);
  expect(job.status).toBe('succeeded');

  const book = await call(`/books/${bookId}`);
  expect(book.body.chapters.length).toBeGreaterThan(0);
  chapterId = book.body.chapters[0].id;
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 上偶发文件占用，忽略即可 */
  }
});

describe('设定卡编辑', () => {
  it('合法 canon 可整体替换，并立即生效', async () => {
    const before = await call(`/books/${bookId}`);
    const canon = before.body.canon;
    const next = {
      ...canon,
      invariant_rules: [...canon.invariant_rules, '测试新增铁律：不得在公共场合暴露能力'],
    };

    const res = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: next }),
    });
    expect(res.status).toBe(200);

    const after = await call(`/books/${bookId}`);
    expect(after.body.canon.invariant_rules).toHaveLength(next.invariant_rules.length);
  });

  it('结构不完整（主角不足 2 人）返回 422', async () => {
    const before = await call(`/books/${bookId}`);
    const res = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: { ...before.body.canon, protagonist_team: [] } }),
    });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('canon_invalid');
  });
});

describe('卷蓝图编辑', () => {
  it('可更新卷主题与逐章任务', async () => {
    const before = await call(`/books/${bookId}`);
    const volume = before.body.volumes[0];
    expect(volume.chapterPlan).toBeTruthy();

    const res = await call(`/books/${bookId}/volumes/1`, {
      method: 'PATCH',
      body: JSON.stringify({
        theme: '新主题：账本背后的第二个人',
        chapterPlan: { ...volume.chapterPlan, '1': '重写后的第一章任务：图书馆发现异常' },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body.volume.chapterPlan['1']).toContain('重写后的第一章');
  });

  it('章号超出本卷范围返回 400', async () => {
    const res = await call(`/books/${bookId}/volumes/1`, {
      method: 'PATCH',
      body: JSON.stringify({ chapterPlan: { '60': '越界任务' } }),
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_input');
  });

  it('未生成的卷会创建空蓝图', async () => {
    const res = await call(`/books/${bookId}/volumes/9`, {
      method: 'PATCH',
      body: JSON.stringify({ theme: '预创建的卷' }),
    });
    expect(res.status).toBe(200);
    expect(res.body.volume.volumeIndex).toBe(9);
    expect(res.body.volume.theme).toBe('预创建的卷');
  });
});

describe('单章重新生成', () => {
  it('返回任务并追加新版本，旧版本保留', async () => {
    const started = await call(`/chapters/${chapterId}/regenerate`, { method: 'POST' });
    expect(started.status).toBe(202);

    const job = await waitJob(started.body.jobId);
    expect(job.status).toBe('succeeded');

    const versions = await call(`/chapters/${chapterId}/versions`);
    expect(versions.status).toBe(200);
    expect(versions.body.length).toBe(2);
    expect(versions.body[0].source).toContain('regenerate');

    const chapter = await call(`/chapters/${chapterId}`);
    expect(chapter.body.content.length).toBeGreaterThan(0);
  });
});

describe('删除章节并按卷补齐', () => {
  it('删除后章节消失，重跑整卷只补这一章', async () => {
    const before = await call(`/books/${bookId}`);
    const total = before.body.chapters.length;
    expect(total).toBeGreaterThan(1);

    const removed = await call(`/chapters/${chapterId}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);

    const gone = await call(`/chapters/${chapterId}`);
    expect(gone.status).toBe(404);

    const afterDelete = await call(`/books/${bookId}`);
    expect(afterDelete.body.chapters.length).toBe(total - 1);

    const rerun = await call(`/books/${bookId}/generate`, {
      method: 'POST',
      body: JSON.stringify({ volumeIndex: 1 }),
    });
    expect(rerun.status).toBe(202);
    const job = await waitJob(rerun.body.jobId);
    expect(job.status).toBe('succeeded');
    expect(job.completed).toBe(1);

    const restored = await call(`/books/${bookId}`);
    expect(restored.body.chapters.length).toBe(total);
  });
});

describe('改稿后的记忆刷新', () => {
  it('保存正文后标记摘要待更新，后台重算完成后自动清零', async () => {
    const target = await chapterAt(2);
    const content = `${target.content}\n\n人工补写一段，用来触发摘要重算。`;

    const saved = await call(`/chapters/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content }),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.summaryStale).toBe(true);
    expect(saved.body.updatedAt).toBeTruthy();

    let latest = saved.body;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const current = await call(`/chapters/${target.id}`);
      latest = current.body;
      if (!current.body.summaryStale) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(latest.summaryStale).toBe(false);
    expect(latest.summary.length).toBeGreaterThan(0);
    expect(latest.summary).not.toBe(target.summary);
  });

  it('手动刷新接口可重算摘要', async () => {
    const target = await chapterAt(2);
    const res = await call(`/chapters/${target.id}/summary`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.body.summaryStale).toBe(false);
    expect(res.body.summary.length).toBeGreaterThan(0);
  });
});

describe('章节保存乐观锁', () => {
  it('旧 updatedAt 写入返回 409，使用最新基线可继续保存', async () => {
    const target = await chapterAt(3);
    const baseline = target.updatedAt;

    const first = await call(`/chapters/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: `${target.content}\n\n第一次保存。`, updatedAt: baseline }),
    });
    expect(first.status).toBe(200);

    const stale = await call(`/chapters/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: `${target.content}\n\n旧窗口的并发写入。`, updatedAt: baseline }),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('conflict');
    expect(stale.body.currentUpdatedAt).toBe(first.body.updatedAt);

    const retry = await call(`/chapters/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: `${target.content}\n\n用最新基线重试。`, updatedAt: first.body.updatedAt }),
    });
    expect(retry.status).toBe(200);

    // 不带 updatedAt 视为强制覆盖，兼容旧客户端
    const force = await call(`/chapters/${target.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: `${target.content}\n\n强制覆盖。` }),
    });
    expect(force.status).toBe(200);
  });
});

describe('任务失败明细', () => {
  it('jobs 接口返回失败章节与原因', async () => {
    const jobId = uid();
    const at = new Date().toISOString();
    exec(
      `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed,
        stage, message, failures, created_at, updated_at)
       VALUES (?, (SELECT id FROM users WHERE email = ?), ?, 'volume', 2, 'succeeded', 5, 4, 1,
        '完成', '本卷完成：5 章，失败 1 章', ?, ?, ?)`,
      jobId, 'chapter-admin@example.com', bookId,
      JSON.stringify([{ chapterIndex: 4, message: '模拟失败：模型输出为空', at }]),
      at, at,
    );

    const res = await call(`/jobs/${jobId}`);
    expect(res.status).toBe(200);
    expect(res.body.failures).toHaveLength(1);
    expect(res.body.failures[0].chapterIndex).toBe(4);
    expect(res.body.failures[0].message).toContain('模型输出为空');
  });
});
