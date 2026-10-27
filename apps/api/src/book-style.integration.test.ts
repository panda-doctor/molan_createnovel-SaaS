import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 文风预设集成测试：建书携带、详情回读、canon 之后仍可改、非法 id 被拦。
 * 不调用模型：canon 直接用 PATCH /books/:id/canon 写入合法结构。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-book-style-'));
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

function bookPayload(title: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title,
    genre: '都市校园·系统流',
    platform: 'fanqie',
    topic: '一个关于校园兼职渠道的悬疑故事，用来验证文风预设字段',
    totalChapters: 20,
    volumeSize: 5,
    wordsPerChapter: 2000,
    ...extra,
  };
}

/** 结构完整的设定卡，用于把书推进到 canon 已生成状态 */
function validCanon(): Record<string, unknown> {
  return {
    worldview: { era_and_region: { era: '2010 年代', region: '南方省会' } },
    main_line: { overall_goal: '查清兼职渠道背后的产业链' },
    protagonist_team: [
      { id: 'C01', role: '主角', name: '陈默' },
      { id: 'C02', role: '配角', name: '温柚' },
    ],
    invariant_rules: ['能力的代价必须写清', '同名实体全书唯一', '不得提前泄底'],
  };
}

beforeAll(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'book-style@example.com',
      password: 'password1234',
      name: '文风测试',
      phone: '13911110007',
    }),
  });
  expect(registered.status).toBe(201);
  // 本文件要建多本书，切到工作室档；建书上限由 plan-limits 用例覆盖
  exec("UPDATE users SET plan = 'studio', trial_ends_at = NULL WHERE email = ?", 'book-style@example.com');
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

describe('文风预设', () => {
  it('建书时可选，详情按原值回读', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('文风预设书', { stylePreset: 'punchy' })),
    });
    expect(created.status).toBe(201);

    const detail = await call(`/books/${created.body.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.stylePreset).toBe('punchy');
  });

  it('不传时默认 default（存量书与老客户端行为不变）', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('默认文风书')),
    });
    expect(created.status).toBe(201);
    const detail = await call(`/books/${created.body.id}`);
    expect(detail.body.stylePreset).toBe('default');
  });

  it('非法预设 id 返回 400，而不是静默回落到默认文风', async () => {
    const rejected = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('非法文风书', { stylePreset: 'no-such-preset' })),
    });
    expect(rejected.status).toBe(400);
    expect(String(rejected.body.message)).toContain('文风预设不存在');
  });

  it('设定卡生成后仍可改文风，且不影响设定卡本身', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('中途改文风书', { stylePreset: 'default' })),
    });
    const bookId = created.body.id as string;

    const saved = await call(`/books/${bookId}/canon`, {
      method: 'PATCH',
      body: JSON.stringify({ canon: validCanon() }),
    });
    expect(saved.status).toBe(200);

    // 建书字段在 canon 之后被锁住，但文风预设不在其中
    const locked = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({ genre: '都市异能' }),
    });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toBe('canon_locked');

    const switched = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({ stylePreset: 'tender' }),
    });
    expect(switched.status).toBe(200);

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.stylePreset).toBe('tender');
    // 改文风不应动到设定卡
    expect(detail.body.canon.protagonist_team).toHaveLength(2);
    expect(detail.body.canon.orientation).toBeUndefined();
  });

  it('canon 之后改文风也校验 id', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('改文风校验书')),
    });
    const rejected = await call(`/books/${created.body.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ stylePreset: 'nope' }),
    });
    expect(rejected.status).toBe(400);
  });
});

describe('书级策略（记忆窗口 / 群像配比）', () => {
  // 本文件的库是独立的临时库；策略用例还要新建几本书，先清掉前面的用例留下的，
  // 否则会撞上工作室档 6 本上限（配额本身已由 plan-limits 用例覆盖）
  beforeAll(async () => {
    const list = await call('/books');
    for (const item of (list.body ?? []) as Array<{ id: string }>) {
      await call(`/books/${item.id}`, { method: 'DELETE' });
    }
  });

  it('不传策略时详情返回默认值（等于改造前的硬编码行为）', async () => {
    const created = await call('/books', { method: 'POST', body: JSON.stringify(bookPayload('默认策略书')) });
    const detail = await call(`/books/${created.body.id}`);
    expect(detail.body.policies).toEqual({
      memory: { recentChapters: 3 },
      cast: { always: 2, rotate: 1, rotateVillainEvery: 3 },
      review: { tone: 'standard' },
    });
  });

  it('审稿尺度只能选预设：合法值生效，非法值 400', async () => {
    const strict = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('严格审稿书', { policies: { review: { tone: 'strict' } } })),
    });
    expect(strict.status).toBe(201);
    expect((await call(`/books/${strict.body.id}`)).body.policies.review.tone).toBe('strict');

    const rejected = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('非法尺度书', { policies: { review: { tone: '写一段自定义审稿词' } } })),
    });
    expect(rejected.status).toBe(400);
  });

  it('可只覆盖部分字段，其余取默认', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('群像策略书', { policies: { cast: { always: 4, rotate: 2 } } })),
    });
    expect(created.status).toBe(201);
    const detail = await call(`/books/${created.body.id}`);
    expect(detail.body.policies.cast).toEqual({ always: 4, rotate: 2, rotateVillainEvery: 3 });
    expect(detail.body.policies.memory.recentChapters).toBe(3);
  });

  it('越界数值被 400 拒绝（而不是静默夹紧）', async () => {
    const rejected = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('越界策略书', { policies: { cast: { always: 99 } } })),
    });
    expect(rejected.status).toBe(400);
  });

  it('拼错字段名被 400 拒绝（strict：静默不生效比报错更难排查）', async () => {
    const rejected = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('拼错字段书', { policies: { cast: { allways: 3 } } })),
    });
    expect(rejected.status).toBe(400);
  });

  it('设定卡生成后仍可调整策略，而建书字段仍被锁住', async () => {
    const created = await call('/books', {
      method: 'POST',
      body: JSON.stringify(bookPayload('中途调策略书', { policies: { memory: { recentChapters: 3 } } })),
    });
    const bookId = created.body.id as string;
    const saved = await call(`/books/${bookId}/canon`, { method: 'PATCH', body: JSON.stringify({ canon: validCanon() }) });
    expect(saved.status).toBe(200);

    const patched = await call(`/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify({ policies: { memory: { recentChapters: 8 }, cast: { always: 3 } } }),
    });
    expect(patched.status).toBe(200);

    const detail = await call(`/books/${bookId}`);
    expect(detail.body.policies.memory.recentChapters).toBe(8);
    expect(detail.body.policies.cast.always).toBe(3);
    const locked = await call(`/books/${bookId}`, { method: 'PATCH', body: JSON.stringify({ topic: '换一个主题试试看' }) });
    expect(locked.status).toBe(409);
  });
});