import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P2 回归：卷蓝图不再静默降级。
 *   - 真实模型必须覆盖全部章号，否则 blueprint_incomplete，且不写占位任务
 *   - 非法 JSON → blueprint_failed
 *   - 未绑定 Key → demo 占位，source=demo
 *   - force 重生成会覆盖旧计划并清空 blueprint_error
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-blueprint-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, one } = await import('./db');
const { encryptSecret } = await import('./crypto');
const { regenerateVolumeBlueprint, isPlaceholderBlueprintPlan, BlueprintError } = await import('./generation');

const realFetch = globalThis.fetch;
let handler: () => Response = () => {
  throw new Error('handler not set');
};
let calls = 0;

vi.stubGlobal('fetch', async () => {
  calls += 1;
  return handler();
});

function llmReply(content: string): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 200 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function seedUser(id: string, withKey: boolean): void {
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, created_at)
     VALUES (?, ?, ?, 'hash', 'creator', 'active', ?, ?)`,
    id, `${id}@example.com`, '蓝图测试', `139${String(id.length).padStart(8, '0')}`, '2026-01-01T00:00:00.000Z',
  );
  if (withKey) {
    exec(
      `INSERT INTO api_keys (user_id, cipher, last4, provider, model, status, updated_at)
       VALUES (?, ?, '1234', 'deepseek', 'deepseek-chat', 'active', ?)`,
      id, encryptSecret('sk-blueprint-test-123456'), '2026-01-01T00:00:00.000Z',
    );
  }
}

function seedBook(userId: string): string {
  const bookId = `b-${userId}`;
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size,
                        words_per_chapter, status, canon_json, created_at, updated_at)
     VALUES (?, ?, '蓝图测试书', '都市', 'fanqie', '一个关于账本的故事', 6, 3, 2200, 'ready', ?, ?, ?)`,
    bookId, userId,
    JSON.stringify({
      main_line: { overall_goal: '查清账本', stages: ['起', '承'] },
      protagonist_team: [{ id: 'C1', name: '陈默' }],
      invariant_rules: ['不得穿越'],
    }),
    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
  );
  return bookId;
}

const fullChapters = { '1': '第一章任务', '2': '第二章任务', '3': '第三章任务' };

beforeAll(() => {
  seedUser('u-bp-llm', true);
  seedUser('u-bp-demo', false);
});

beforeEach(() => {
  // 每个用例一本新书（volumes 随 books 级联删除）
  exec('DELETE FROM volumes');
  exec('DELETE FROM books');
});

afterEach(() => {
  calls = 0;
  handler = () => {
    throw new Error('handler not set');
  };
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

describe('卷蓝图可信度', () => {
  it('完整 JSON：写入 source=llm，覆盖全部章号', async () => {
    const bookId = seedBook('u-bp-llm');
    handler = () => llmReply(JSON.stringify({ title: '第1卷 账本', theme: '调查', chapters: fullChapters, volume_cliffhanger: '线索断了' }));

    const volume = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1);
    expect(volume.blueprintSource).toBe('llm');
    expect(volume.chapterPlan).toEqual(fullChapters);
    expect(volume.theme).toBe('调查');

    const row = one<{ blueprint_source: string; blueprint_error: string | null; chapter_plan: string }>(
      'SELECT blueprint_source, blueprint_error, chapter_plan FROM volumes WHERE book_id = ? AND volume_index = 1',
      bookId,
    );
    expect(row?.blueprint_source).toBe('llm');
    expect(row?.blueprint_error).toBeNull();
  });

  it('缺章：重试后仍缺则 blueprint_incomplete，且不写占位任务', async () => {
    const bookId = seedBook('u-bp-llm');
    handler = () => llmReply(JSON.stringify({
      title: '第1卷', chapters: calls === 1 ? { '1': '第一章' } : { '2': '第二章' },
    }));

    const error = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BlueprintError);
    expect((error as InstanceType<typeof BlueprintError>).code).toBe('blueprint_incomplete');

    const row = one<{ n: number }>('SELECT COUNT(*) AS n FROM volumes WHERE book_id = ?', bookId);
    expect(row?.n).toBe(0);
  });

  it('非法 JSON：两次解析失败后 blueprint_failed', async () => {
    const bookId = seedBook('u-bp-llm');
    handler = () => llmReply('这不是 JSON');
    await expect(regenerateVolumeBlueprint('u-bp-llm', bookId, 1)).rejects.toMatchObject({ code: 'blueprint_failed' });
    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM volumes WHERE book_id = ?', bookId)?.n).toBe(0);
  });

  it('未绑定 Key：走 demo 占位并标记 source=demo', async () => {
    const bookId = seedBook('u-bp-demo');
    const volume = await regenerateVolumeBlueprint('u-bp-demo', bookId, 1);
    expect(volume.blueprintSource).toBe('demo');
    expect(Object.keys(volume.chapterPlan).sort()).toEqual(['1', '2', '3']);
    expect(calls).toBe(0); // 没有请求厂商
  });

  it('force 重生成会覆盖旧计划并清空 blueprint_error', async () => {
    const bookId = seedBook('u-bp-llm');
    exec(
      `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status, blueprint_source, blueprint_error)
       VALUES ('v-old', ?, 1, '旧卷', '', '', ?, 'planned', 'fallback', '上次失败')`,
      bookId, JSON.stringify({ 1: '旧占位任务', 2: '旧占位任务', 3: '旧占位任务' }),
    );
    handler = () => llmReply(JSON.stringify({ title: '新卷', chapters: fullChapters }));

    const volume = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1);
    expect(volume.blueprintSource).toBe('llm');
    expect(volume.title).toBe('新卷');
    const row = one<{ blueprint_error: string | null }>(
      'SELECT blueprint_error FROM volumes WHERE book_id = ? AND volume_index = 1', bookId,
    );
    expect(row?.blueprint_error).toBeNull();
  });

  it('占位文案识别：历史 mock 任务可被识别，真实任务不会误判', () => {
    expect(isPlaceholderBlueprintPlan({
      1: '以一次异常事件切入，主角发现新的线索',
      2: '推进第1个调查节点，代价与阻力同步上升',
      3: '本卷最高冲突爆发，留下下一卷的悬念',
    })).toBe(true);
    expect(isPlaceholderBlueprintPlan({ 1: '陈默在旧楼发现账本', 2: '温柚带来名单' })).toBe(false);
    expect(isPlaceholderBlueprintPlan({})).toBe(false);
  });
});
