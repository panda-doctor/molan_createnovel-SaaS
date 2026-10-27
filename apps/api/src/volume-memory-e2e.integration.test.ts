import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 卷级长程记忆的端到端验收（补 P2a 遗留的验证缺口）。
 *
 * 断言方式刻意不读提示词原文：读原文既脆又难维护。改为读**本章记忆痕迹**
 * （chapters.memory_json）——它记录本章实际注入了哪些记忆，正好是"这章参考了什么"的答案。
 *
 * 全链路：写好的前 5 章 + 卷概要 → 触发下一章生成（演示模式，零 token）→ 查该章 memory_json。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-volume-e2e-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';

async function call(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  return {
    status: response.status,
    body: type.includes('application/json') ? await response.json() : await response.text(),
  };
}

const VALID_CANON = {
  worldview: { era_and_region: { era: '2010 年代', region: '南方省会' } },
  main_line: { overall_goal: '查清兼职渠道背后的产业链' },
  protagonist_team: [
    { id: 'C01', role: '主角', name: '陈默' },
    { id: 'C02', role: '配角', name: '温柚' },
  ],
  invariant_rules: ['能力的代价必须写清', '同名实体全书唯一', '不得提前泄底'],
};

/** 建一本处于 ready 状态的书（canon 已生成） */
async function makeReadyBook(title: string): Promise<string> {
  const created = await call('/books', {
    method: 'POST',
    body: JSON.stringify({
      title, genre: '都市校园·系统流', platform: 'fanqie',
      topic: '一个关于校园兼职渠道的悬疑故事，用于端到端验收长程记忆注入',
      totalChapters: 20, volumeSize: 5, wordsPerChapter: 2000,
    }),
  });
  expect(created.status).toBe(201);
  const bookId = created.body.id as string;
  const saved = await call(`/books/${bookId}/canon`, { method: 'PATCH', body: JSON.stringify({ canon: VALID_CANON }) });
  expect(saved.status).toBe(200);
  return bookId;
}

/** 直接写入"已完成的第 1 卷"（前 5 章），避免真的跑 5 次生成 */
function seedVolumeOne(bookId: string): void {
  for (let index = 1; index <= 5; index += 1) {
    exec(
      `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, 2000, ?, 'generated', ?, ?)`,
      `${bookId}-c${index}`, bookId, index, `第${index}章`, '正文占位', `ch${index}：主角推进了第 ${index} 步。`,
      new Date().toISOString(), new Date().toISOString(),
    );
  }
}

function writeVolumeSummary(bookId: string, volumeIndex: number, summary: string): void {
  exec(
    'INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    `${bookId}-v${volumeIndex}`, bookId, volumeIndex, summary, 'compressed', summary.length, new Date().toISOString(),
  );
}

/** 触发下一章生成（演示模式）并等任务收口 */
async function generateNextAndWait(bookId: string): Promise<void> {
  const started = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
  expect(started.status).toBe(202);
  const jobId = started.body.jobId as string;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const job = await call(`/jobs/${jobId}`);
    if (job.body?.status === 'succeeded' || job.body?.status === 'failed') {
      expect(job.body.status).toBe('succeeded');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('生成任务未在预期时间内收口');
}

function memoryOf(bookId: string, chapterIndex: number): any {
  const row = one<{ memory_json: string | null }>(
    'SELECT memory_json FROM chapters WHERE book_id = ? AND chapter_index = ?', bookId, chapterIndex,
  );
  expect(row?.memory_json).toBeTruthy();
  return JSON.parse(String(row?.memory_json));
}

beforeAll(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${(typeof address === 'object' && address ? address.port : 0)}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'volume-e2e@example.com', password: 'password1234', name: '长程验收', phone: '13911110008' }),
  });
  expect(registered.status).toBe(201);
  // 本文件要建 2 本书并各生成 1 章，切到工作室档（配额与上限本身由 plan-limits 覆盖）
  exec("UPDATE users SET plan = 'studio', trial_ends_at = NULL WHERE email = ?", 'volume-e2e@example.com');
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('长程记忆端到端', () => {
  it('有卷概要时，下一卷的章节确实注入了它', async () => {
    const bookId = await makeReadyBook('长程记忆验收书');
    seedVolumeOne(bookId);
    writeVolumeSummary(bookId, 1, '第1卷：主角拆穿收费套路并拿到账本，与钱四海结怨；账本来源尚未回收。');

    await generateNextAndWait(bookId);

    const memory = memoryOf(bookId, 6);
    expect(memory.volumeSummaries).toBe(1);
    expect(memory.recentChapters).toBe(3); // 默认策略：最近 3 章
    expect(memory.chars.volumeSummaries).toBeGreaterThan(20);
    // 记忆痕迹不该包含正文本身（无隐私面）
    expect(JSON.stringify(memory)).not.toContain('正文占位');
  });

  it('没有卷概要时不注入该段（存量书行为不变）', async () => {
    const bookId = await makeReadyBook('无卷概要验收书');
    seedVolumeOne(bookId);

    await generateNextAndWait(bookId);

    const memory = memoryOf(bookId, 6);
    expect(memory.volumeSummaries).toBe(0);
    expect(memory.chars.volumeSummaries).toBe(0);
    expect(memory.recentChapters).toBe(3);
  });

  it('记忆窗口按书级策略生效（改小到 1 章）', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify({
        title: '窄记忆窗口书', genre: '都市校园·系统流', platform: 'fanqie',
        topic: '一个用于验证记忆窗口策略是否真正生效的校园悬疑故事',
        totalChapters: 20, volumeSize: 5, wordsPerChapter: 2000,
        policies: { memory: { recentChapters: 1 } },
      }),
    });
    const bookId = created.body.id as string;
    await call(`/books/${bookId}/canon`, { method: 'PATCH', body: JSON.stringify({ canon: VALID_CANON }) });
    seedVolumeOne(bookId);

    await generateNextAndWait(bookId);

    const memory = memoryOf(bookId, 6);
    expect(memory.recentChapters).toBe(1);
  });
});