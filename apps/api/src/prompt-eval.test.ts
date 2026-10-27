import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildCanonPrompt } from '@novel/engine';

/**
 * 提示词 A/B 评测（P3b/c）。
 * 重点在护栏而不是"跑通"：等价性断言必须真的能拒绝不可归因的对比，
 * 样本数不足必须被标记，默认不留正文。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-prompt-eval-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const db = await import('./db');
const store = await import('./prompt-store');
const evalModule = await import('./prompt-eval');

const USER_ID = 'u-eval';
const BOOK_ID = 'b-eval';
const BOOK = {
  id: BOOK_ID,
  title: '评测样书',
  genre: '都市校园·系统流',
  platform: 'fanqie',
  topic: '一个用于提示词 A/B 评测的校园悬疑题材故事',
  core_setting: '积分系统，能力有明确代价',
  total_chapters: 20,
  volume_size: 5,
  words_per_chapter: 2000,
};

function seed(): void {
  db.exec('DELETE FROM events');
  db.exec('DELETE FROM prompt_eval_runs');
  db.exec('DELETE FROM prompt_segments');
  db.exec('DELETE FROM books');
  db.exec('DELETE FROM users');
  db.exec(
    'INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    USER_ID, 'eval@example.com', '评测', 'x', 'studio', new Date().toISOString(),
  );
  db.exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?)`,
    BOOK_ID, USER_ID, BOOK.title, BOOK.genre, BOOK.platform, BOOK.topic, BOOK.core_setting,
    20, 5, 2000, new Date().toISOString(), new Date().toISOString(),
  );
  store.invalidatePromptCache();
}

beforeEach(seed);

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('变量可比性（硬门）', () => {
  const build = (overrides: Record<string, string>) => buildCanonPrompt({
    topic: BOOK.topic,
    genre: BOOK.genre,
    platform: BOOK.platform,
    coreSetting: BOOK.core_setting,
    totalChapters: BOOK.total_chapters,
    volumeSize: BOOK.volume_size,
    wordsPerChapter: BOOK.words_per_chapter,
    overrides: overrides as never,
  });

  it('两侧只有被评测段不同时通过，并返回归一化后的提示词', () => {
    const normalized = evalModule.assertPromptEquivalence({
      segmentKey: 'canon.skeleton',
      baseline: { version: 0, body: '骨架 A', sha256: 'a' },
      candidate: { version: 1, body: '骨架 B 长一些', sha256: 'b' },
      build,
    });
    expect(normalized).toContain('<<SEGMENT-UNDER-EVAL>>');
    expect(normalized).not.toContain('骨架 A');
    expect(normalized).not.toContain('骨架 B');
  });

  it('除评测段外还有别的差异时**拒绝运行**（这是断言真正起作用的证据）', () => {
    expect(() => evalModule.assertPromptEquivalence({
      segmentKey: 'canon.skeleton',
      baseline: { version: 0, body: '骨架 A', sha256: 'a' },
      // 两侧正文确实不同（4 字符 vs 8 字符）
      candidate: { version: 1, body: '骨架 B 长一些', sha256: 'b' },
      // 但 build 还依赖了段文本之外的信息（长度），归一化后仍不相等 → 必须拒绝
      build: (overrides) => `${build(overrides)}|len:${(overrides.canonSkeleton ?? '').length}`,
    })).toThrow(/拒绝运行/);
  });

  it('不支持的段直接报错并列出可评测的段', () => {
    expect(() => evalModule.assertPromptEquivalence({
      segmentKey: 'style.punchy',
      baseline: { version: 0, body: 'x', sha256: 'a' },
      candidate: { version: 1, body: 'y', sha256: 'b' },
      build,
    })).toThrow(/不支持 A\/B 评测/);
  });

  it('成本预估按两侧各 N 次计算', () => {
    expect(evalModule.estimateEvalCost(BOOK, 3).calls).toBe(6);
    expect(evalModule.estimateEvalCost(BOOK, 5).promptChars).toBeGreaterThan(0);
  });
});

describe('侧解析', () => {
  it('version 0 表示代码默认值，非法段被拒', () => {
    const side = evalModule.resolveSide('canon.skeleton', 0);
    expect(side.version).toBe(0);
    expect(side.body.length).toBeGreaterThan(100);
    expect(() => evalModule.resolveSide('qc.aiBannedWords', 0)).toThrow(/白名单/);
  });

  it('指定版本取该版本内容', () => {
    store.saveSegment('canon.skeleton', '评测用骨架 v1', { actor: 'tester' });
    const side = evalModule.resolveSide('canon.skeleton', 1);
    expect(side.body).toBe('评测用骨架 v1');
    expect(side.sha256).toHaveLength(64);
  });
});

describe('执行与存档', () => {
  it('样本数不足时给出明确警告（不能作为结论）', async () => {
    store.saveSegment('canon.skeleton', '骨架 v1', { actor: 'tester' });
    const result = await evalModule.runPromptEval({
      userId: USER_ID, book: BOOK, segmentKey: 'canon.skeleton',
      fromVersion: 0, toVersion: 1, samples: 2, actor: 'tester',
    });
    expect(result.warning).toContain('不能作为');
    expect(result.baselineMetrics.samples).toBe(2);
    expect(result.candidateMetrics.samples).toBe(2);
  });

  it('演示模式下两侧指标一致（生成是 topic 确定性的），但不影响流水线验证', async () => {
    store.saveSegment('canon.skeleton', '骨架 v1', { actor: 'tester' });
    const result = await evalModule.runPromptEval({
      userId: USER_ID, book: BOOK, segmentKey: 'canon.skeleton',
      fromVersion: 0, toVersion: 1, samples: 3, actor: 'tester',
    });
    expect(result.baselineMetrics.validRate).toBe(1);
    expect(result.candidateMetrics.validRate).toBe(1);
    expect(result.baselineMetrics.distinctNames).toBeGreaterThan(0);
    expect(result.candidateMetrics.nameRepeatRate).toBe(result.baselineMetrics.nameRepeatRate);
    // 可比变量被完整记录，事后可核对
    expect(result.variables.model).toBe('demo');
    expect(result.variables.orientation).toBeTruthy();
    expect(result.variables.inputSha256).toHaveLength(64);
  });

  it('默认只存指标与哈希，不留正文；开启后写明留存', async () => {
    store.saveSegment('canon.skeleton', '骨架 v1', { actor: 'tester' });
    await evalModule.runPromptEval({
      userId: USER_ID, book: BOOK, segmentKey: 'canon.skeleton',
      fromVersion: 0, toVersion: 1, samples: 1, actor: 'tester',
    });
    const kept = await evalModule.runPromptEval({
      userId: USER_ID, book: BOOK, segmentKey: 'canon.skeleton',
      fromVersion: 0, toVersion: 1, samples: 1, actor: 'tester', keepSamples: true,
    });
    expect(kept.baselineMetrics.samples).toBe(1);

    const rows = evalModule.listEvalRuns(BOOK_ID);
    expect(rows).toHaveLength(2);
    const withoutSamples = rows.find((row) => row.samples_kept === 0)!;
    const withSamples = rows.find((row) => row.samples_kept === 1)!;
    expect(withoutSamples).toBeTruthy();
    expect(withSamples).toBeTruthy();

    const stored = db.one<{ samples_json: string | null }>('SELECT samples_json FROM prompt_eval_runs WHERE samples_kept = 0');
    expect(stored?.samples_json).toBeNull();
  });

  it('记录评测事件，便于追溯谁在何时跑了什么对比', async () => {
    store.saveSegment('canon.skeleton', '骨架 v1', { actor: 'tester' });
    await evalModule.runPromptEval({
      userId: USER_ID, book: BOOK, segmentKey: 'canon.skeleton',
      fromVersion: 0, toVersion: 1, samples: 1, actor: 'ops',
    });
    const row = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE name = 'prompt_eval_done'");
    expect(row?.n).toBe(1);
  });
});