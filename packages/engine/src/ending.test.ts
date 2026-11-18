import { describe, expect, it } from 'vitest';
import { endingGuidanceFor, isKeyEndingNode } from './ending';
import type { ChapterBeat } from './beat';
import { buildChapterPrompt } from './prompts';
import { buildReviewPrompt, buildRewritePrompt } from './review';

const opts = { volumeSize: 20, totalChapters: 600 };

describe('章末收束节奏', () => {
  it('普通章自然收束；约每 4 章与卷末才是关键节点', () => {
    for (const index of [1, 2, 3, 5, 6, 7]) {
      expect(isKeyEndingNode(index, opts)).toBe(false);
      expect(endingGuidanceFor(index, opts)).toContain('自然收束');
      expect(endingGuidanceFor(index, opts)).toContain('禁止疑问句');
    }
    for (const index of [4, 8, 12, 20, 600]) {
      expect(isKeyEndingNode(index, opts)).toBe(true);
      expect(endingGuidanceFor(index, opts)).toContain('关键剧情节点');
    }
  });

  it('普通章明确禁止新人物/新冲突与疑问式结尾', () => {
    const text = endingGuidanceFor(2, opts);
    expect(text).toContain('禁止疑问句');
    expect(text).toContain('禁止在结尾强行新增人物、冲突或线索');
    expect(text).toContain('关系变化与小情节闭环');
  });

  it('关键节点也只是允许，不是必须留悬念', () => {
    const text = endingGuidanceFor(4, opts);
    expect(text).toContain('决定是否留');
    expect(text).toContain('不得用疑问句');
  });
});

describe('结尾口径注入', () => {
  const chapterInput = {
    bookTitle: '测试书',
    chapterIndex: 2,
    genre: '女频·甜宠',
    canonText: '{}',
    castText: '[]',
    prevSummaries: '无',
    outlineText: '推进',
    redlineText: '无',
    targetWords: { min: 1800, max: 2600 },
    endingGuidance: endingGuidanceFor(2, opts),
  };

  it('正文提示词注入【本章结尾口径】', () => {
    expect(buildChapterPrompt(chapterInput)).toContain('【本章结尾口径】');
    expect(buildChapterPrompt(chapterInput)).toContain('自然收束');
  });

  it('审稿提示词要求不要反向要求强悬念', () => {
    const prompt = buildReviewPrompt({
      chapterIndex: 2, content: '正文', wordCount: 2000,
      outlineText: '推进', canonText: '{}', castText: '[]', prevSummaries: '无',
      redlineText: '无', roleText: '审稿', structText: '{}',
      endingGuidance: endingGuidanceFor(2, opts),
    });
    expect(prompt).toContain('不要因为章末没有强悬念');
    expect(prompt).toContain('本章结尾口径');
  });

  it('重写提示词继续带结尾口径', () => {
    const prompt = buildRewritePrompt({
      chapterIndex: 2, previousText: '旧正文', qcBlock: '', p0Block: '',
      reviewIssues: '', outlineText: '推进', redlineText: '无',
      targetWords: { min: 1800, max: 2600 }, endingGuidance: endingGuidanceFor(2, opts),
    });
    expect(prompt).toContain('【本章结尾口径】');
    expect(prompt).toContain('自然收束');
  });
});

describe('结构化节拍注入', () => {
  const beat: ChapterBeat = {
    task: '两人核对收据',
    relationship_change: { characters: ['陈默', '温柚'], from: '单向求助', to: '开始互相信任' },
    conflict_level: 2,
    ending: { mode: 'object', note: '温柚把合同压在水杯下面' },
    hook: null,
  };
  const recentEndings = ['上一章结尾：他把门带上'];

  it('正文提示词用节拍，不再使用通用结尾口径', () => {
    const prompt = buildChapterPrompt({
      bookTitle: '账本',
      chapterIndex: 2,
      chapterTask: beat.task,
      outlineText: '推进',
      canonText: '{}',
      castText: '[]',
      prevSummaries: '无',
      redlineText: '无',
      targetWords: { min: 1800, max: 2600 },
      beat,
      recentEndings,
    });
    expect(prompt).toContain('【本章节拍（硬约束）】');
    expect(prompt).toContain('温柚把合同压在水杯下面');
    expect(prompt).toContain('【最近章节结尾');
    expect(prompt).not.toContain('【本章结尾口径】');
  });

  it('审稿提示词有节拍结尾验收，且不反向要求强悬念', () => {
    const prompt = buildReviewPrompt({
      chapterIndex: 2, content: '正文', wordCount: 2000,
      outlineText: '推进', canonText: '{}', castText: '[]', prevSummaries: '无',
      redlineText: '无', roleText: '审稿', structText: '{}',
      beat,
      recentEndings,
    });
    expect(prompt).toContain('【结尾验收】');
    expect(prompt).toContain('不要因为章末没有强悬念');
    expect(prompt).toContain('【最近章节结尾');
  });

  it('重写提示词带节拍与最近结尾', () => {
    const prompt = buildRewritePrompt({
      chapterIndex: 2, previousText: '旧正文', qcBlock: '', p0Block: '',
      reviewIssues: '', outlineText: '推进', redlineText: '无',
      targetWords: { min: 1800, max: 2600 }, beat, recentEndings,
    });
    expect(prompt).toContain('【本章节拍（硬约束）】');
    expect(prompt).toContain('【最近章节结尾');
  });
});
