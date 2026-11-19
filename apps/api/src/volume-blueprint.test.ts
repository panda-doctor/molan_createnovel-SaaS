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
const { regenerateVolumeBlueprint, ensureVolume, isPlaceholderBlueprintPlan, BlueprintError } = await import('./generation');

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

const fullBeats = {
  '1': {
    task: '陈默在旧楼发现账本',
    relationship_change: { characters: ['陈默', '林小夏'], from: '互相试探', to: '第一次并肩' },
    conflict_level: 1,
    ending: { mode: 'action', note: '他把伞递给林小夏，自己淋雨走开' },
    hook: null,
  },
  '2': {
    task: '两人去后勤处核对收据',
    relationship_change: { characters: ['陈默', '温柚'], from: '单向求助', to: '开始互相信任' },
    conflict_level: 2,
    ending: { mode: 'object', note: '温柚把没盖章的合同压在水杯下面' },
    hook: { intensity: 1, kind: 'information', note: '合同背面多出一行陌生编号', tied_to: '温柚开始信任陈默' },
  },
  '3': {
    task: '旧实验楼对峙，证据被毁',
    relationship_change: { characters: ['陈默', '林小夏'], from: '并肩', to: '林小夏决定不再隐瞒' },
    conflict_level: 4,
    ending: { mode: 'reveal', note: '林小夏把手里的备份钥匙放到桌上' },
    hook: { intensity: 2, kind: 'threat', note: '楼下传来第二个人的脚步声', tied_to: '林小夏不再隐瞒' },
  },
};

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
    handler = () => llmReply(JSON.stringify({ title: '第1卷 账本', theme: '调查', chapters: fullBeats, volume_cliffhanger: '线索断了' }));

    const volume = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1);
    expect(volume.blueprintSource).toBe('llm');
    expect(Object.keys(volume.chapterPlan).sort()).toEqual(['1', '2', '3']);
    expect(volume.chapterPlan['1']).toContain('他把伞递给林小夏');
    expect(volume.theme).toBe('调查');

    const row = one<{ blueprint_source: string; blueprint_error: string | null; chapter_plan: string; chapter_beats: string | null }>(
      'SELECT blueprint_source, blueprint_error, chapter_plan, chapter_beats FROM volumes WHERE book_id = ? AND volume_index = 1',
      bookId,
    );
    expect(row?.blueprint_source).toBe('llm');
    expect(row?.blueprint_error).toBeNull();
    expect(JSON.parse(row?.chapter_beats ?? '{}')['1'].task).toBe('陈默在旧楼发现账本');
  });

  it('缺章：重试后仍缺则 blueprint_incomplete，且不写占位任务', async () => {
    const bookId = seedBook('u-bp-llm');
    handler = () => llmReply(JSON.stringify({
      title: '第1卷', chapters: calls === 1 ? { '1': fullBeats['1'] } : { '2': fullBeats['2'] },
    }));

    const error = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BlueprintError);
    expect((error as InstanceType<typeof BlueprintError>).code).toBe('blueprint_incomplete');

    const row = one<{ n: number }>('SELECT COUNT(*) AS n FROM volumes WHERE book_id = ?', bookId);
    expect(row?.n).toBe(0);
  });

  it('字段/结尾方式不合格：重试后 blueprint_incomplete，不写卷', async () => {
    const bookId = seedBook('u-bp-llm');
    const invalid = {
      ...fullBeats,
      '1': { ...fullBeats['1'], ending: { mode: 'quiet', note: '他问：谁在外面？' } },
    };
    handler = () => llmReply(JSON.stringify({ title: '第1卷', chapters: invalid }));

    const error = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BlueprintError);
    expect((error as InstanceType<typeof BlueprintError>).code).toBe('blueprint_incomplete');
    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM volumes WHERE book_id = ?', bookId)?.n).toBe(0);
  });

  it('分布类软问题自动修复后落库，不因同款结尾整卷失败', async () => {
    const bookId = seedBook('u-bp-llm');
    const soft = {
      ...fullBeats,
      '2': { ...fullBeats['2'], ending: { mode: 'action', note: '温柚把合同压在水杯下面' } },
    };
    handler = () => llmReply(JSON.stringify({ title: '第1卷 账本', theme: '调查', chapters: soft }));
    const volume = await regenerateVolumeBlueprint('u-bp-llm', bookId, 1);
    expect(volume.blueprintSource).toBe('llm');
    const row = one<{ chapter_beats: string; blueprint_error: string | null }>(
      'SELECT chapter_beats, blueprint_error FROM volumes WHERE book_id = ? AND volume_index = 1',
      bookId,
    );
    expect(row?.blueprint_error).toBeNull();
    const beats = JSON.parse(row?.chapter_beats ?? '{}');
    expect(beats['2'].ending.mode).not.toBe(beats['1'].ending.mode);
    expect(calls).toBe(1);
  });

  it('同卷并发生成复用同一个 in-flight 请求', async () => {
    const bookId = seedBook('u-bp-llm');
    handler = () => llmReply(JSON.stringify({ title: '第1卷 账本', theme: '调查', chapters: fullBeats }));
    const [first, second] = await Promise.all([
      regenerateVolumeBlueprint('u-bp-llm', bookId, 1),
      regenerateVolumeBlueprint('u-bp-llm', bookId, 1),
    ]);
    expect(first.blueprintSource).toBe('llm');
    expect(second.blueprintSource).toBe('llm');
    expect(calls).toBe(1);
  });

  it('已有 chapter_plan 的旧卷不会因 volumes_json 缺 meta 而重跑蓝图', async () => {
    const bookId = seedBook('u-bp-llm');
    exec(
      `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status, blueprint_source)
       VALUES ('v-existing', ?, 1, '旧卷', '', '', ?, 'planned', 'llm')`,
      bookId, JSON.stringify({ 1: '旧任务一', 2: '旧任务二', 3: '旧任务三' }),
    );
    handler = () => { throw new Error('不应该调用蓝图模型'); };

    const book = one<Record<string, unknown>>('SELECT * FROM books WHERE id = ?', bookId)!;
    const volume = await ensureVolume('u-bp-llm', book as never, 1);
    expect(volume.blueprint_source).toBe('llm');
    expect(Object.keys(JSON.parse(volume.chapter_plan) as Record<string, unknown>)).toHaveLength(3);
    expect(calls).toBe(0);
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
    handler = () => llmReply(JSON.stringify({ title: '新卷', chapters: fullBeats }));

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
