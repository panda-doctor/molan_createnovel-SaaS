import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildBlueprintPrompt, buildCanonPrompt, buildChapterPrompt,
  buildLocalRewritePrompt, buildReviewPrompt, buildSummaryPrompt,
} from './index';
import {
  BLUEPRINT_CASE, CANON_CASE, CHAPTER_CASE, LOCAL_REWRITE_CASE, REVIEW_CASE, SUMMARY_CASE, reviewCaseInput,
} from './prompt-golden-cases';

/**
 * 提示词逐字基线（安全不变量 S1）。
 *
 * 提示词的固定文本块正在从"代码内联"改为"可覆盖结构"。这个测试把四条提示词的
 * 当前输出钉成基线：**没有任何覆盖时，输出必须逐字不变**。它同时是改造可回退的证明——
 * 只要它绿，就说明"零覆盖"路径与改造前完全等价。
 *
 * 有意改动提示词时：先确认失败内容正是你想改的，再更新 fixtures/prompt-golden/*.txt。
 */

const fixtureDir = fileURLToPath(new URL('./fixtures/prompt-golden', import.meta.url));

function golden(name: string): string {
  return readFileSync(join(fixtureDir, name), 'utf8');
}

/** 逐字比对；不一致时给出首个差异位置与上下文，而不是丢一个巨大的 diff。 */
function expectSameAsGolden(actual: string, name: string, builder: string): void {
  const expected = golden(name);
  if (actual === expected) return;
  let at = -1;
  const max = Math.max(actual.length, expected.length);
  for (let index = 0; index < max; index += 1) {
    if (actual[index] !== expected[index]) { at = index; break; }
  }
  const from = Math.max(0, at - 60);
  const tail = at < 0 ? '' : `\n  基线：…${expected.slice(from, at + 60)}…\n  当前：…${actual.slice(from, at + 60)}…`;
  throw new Error(
    `[${builder}] 输出与基线不一致（${name}）\n`
    + `  首个差异位置：第 ${at < 0 ? '（长度不同）' : at} 个字符；长度 基线 ${expected.length} / 当前 ${actual.length}${tail}\n`
    + `  若这是有意的提示词改动，请同步更新 packages/engine/src/fixtures/prompt-golden/${name}`,
  );
}

describe('提示词逐字基线', () => {
  it('设定卡（含人设取向与用户指定人物）', () => {
    expectSameAsGolden(buildCanonPrompt({ ...CANON_CASE }), 'canon.txt', 'buildCanonPrompt');
  });

  it('设定卡（不含取向与 cast，走可选的空段分支）', () => {
    const withoutOptionals = buildCanonPrompt({
      topic: CANON_CASE.topic, genre: CANON_CASE.genre, platform: CANON_CASE.platform,
      coreSetting: CANON_CASE.coreSetting, totalChapters: CANON_CASE.totalChapters,
      volumeSize: CANON_CASE.volumeSize, wordsPerChapter: CANON_CASE.wordsPerChapter,
    });
    expectSameAsGolden(withoutOptionals, 'canon-minimal.txt', 'buildCanonPrompt(minimal)');
  });

  it('单章正文', () => {
    expectSameAsGolden(buildChapterPrompt({ ...CHAPTER_CASE }), 'chapter.txt', 'buildChapterPrompt');
  });

  it('卷蓝图', () => {
    expectSameAsGolden(buildBlueprintPrompt({ ...BLUEPRINT_CASE }), 'blueprint.txt', 'buildBlueprintPrompt');
  });

  it('审稿', () => {
    expectSameAsGolden(buildReviewPrompt(reviewCaseInput() as never), 'review.txt', 'buildReviewPrompt');
  });

  it('摘要（标题 + 摘要规格）', () => {
    expectSameAsGolden(buildSummaryPrompt(SUMMARY_CASE), 'summary.txt', 'buildSummaryPrompt');
  });

  it('选区局部重写', () => {
    expectSameAsGolden(buildLocalRewritePrompt({ ...LOCAL_REWRITE_CASE }), 'local-rewrite.txt', 'buildLocalRewritePrompt');
  });

  it('黄金三章硬性段只在第 1-3 章注入', () => {
    const goldenLine = /【黄金三章·硬性】[^\n]*\n\n/;
    const third = buildChapterPrompt({ ...CHAPTER_CASE, chapterIndex: 3 });
    const fourth = buildChapterPrompt({ ...CHAPTER_CASE, chapterIndex: 4 });
    expect(goldenLine.test(third)).toBe(true);
    expect(goldenLine.test(fourth)).toBe(false);
    // 去掉该段并把章节号归一化后，两者应完全相同 —— 条件注入不得影响其它段落
    const normalize = (text: string) => text.replace(goldenLine, '').replace(/第\d+章/g, '第N章');
    expect(normalize(third)).toBe(normalize(fourth));
  });
});