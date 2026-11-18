import { describe, expect, it } from 'vitest';
import { buildEndingRepairPrompt, inspectEnding } from './ending-check';
import type { ChapterBeat } from './beat';

const beat: ChapterBeat = {
  task: '两人核对收据',
  relationship_change: { characters: ['陈默', '温柚'], from: '单向求助', to: '开始互相信任' },
  conflict_level: 2,
  ending: { mode: 'object', note: '温柚把合同压在水杯下面' },
  hook: null,
};

describe('结尾验收', () => {
  it('具体动作收尾通过', () => {
    expect(inspectEnding('温柚把合同压在水杯下面，起身去关窗。', beat, [])).toEqual([]);
  });

  it('问句与省略号结尾是硬问题', () => {
    expect(inspectEnding('他抬头问：“谁在外面？”', beat, []).map((i) => i.code)).toContain('question');
    expect(inspectEnding('他忽然停住，没有再说下去……', beat, []).map((i) => i.code)).toContain('ellipsis');
  });

  it('无钩子章用短信/电话/新人物硬造悬念是硬问题', () => {
    expect(inspectEnding('这时，手机响了，屏幕上是一个陌生号码。', beat, []).map((i) => i.code)).toContain('new_device');
  });

  it('与最近结尾相同是硬问题', () => {
    const previous = ['温柚把合同压在水杯下面，起身去关窗。'];
    expect(inspectEnding('温柚把合同压在水杯下面，起身去关窗。', beat, previous).map((i) => i.code)).toContain('duplicate_tail');
  });

  it('计划内有钩子的章节允许强悬念，但仍不允许问句', () => {
    const hooked: ChapterBeat = { ...beat, hook: { intensity: 2, kind: 'threat', note: '门外有人', tied_to: '温柚' } };
    expect(inspectEnding('门外传来第二个人的脚步声，温柚把合同收进抽屉。', hooked, [])).toEqual([]);
    expect(inspectEnding('门外是谁？', hooked, []).map((i) => i.code)).toContain('question');
  });

  it('修复提示词只要求重写最后段落', () => {
    const prompt = buildEndingRepairPrompt({
      bookTitle: '账本',
      chapterIndex: 2,
      selection: '他忽然停住，没有再说下去……',
      beat,
      recentEndings: [],
      issues: [{ code: 'ellipsis', severity: 'hard', message: '无钩子章用省略号吊胃口' }],
    });
    expect(prompt).toContain('只重写这两段');
    expect(prompt).toContain('温柚把合同压在水杯下面');
    expect(prompt).toContain('无钩子章用省略号吊胃口');
  });
});
