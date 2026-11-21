import { describe, expect, it } from 'vitest';
import { buildEndingRepairPrompt, inspectDuplicateText, inspectEnding } from './ending-check';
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

  it('大段复写最近章节结尾会被识别', () => {
    const copied = '苏晚从里间拎出两盒砂锅外卖，搁在柜台上：“先吃饭，顾警官来了再对线索。”陈默揭开盒盖，热气扑了一脸。他拿起筷子，眼睛还盯着本子封面。';
    const previous = [{
      chapterIndex: 9,
      text: `前文。${copied}周秉坤，他记下了。`,
    }];
    const text = `陈默把名片压进玻璃板底下。${copied}周秉坤，他记下了。`;
    expect(inspectDuplicateText(text, previous).map((i) => i.code)).toContain('duplicate_text');
  });

  it('复写不同章节则通过', () => {
    const previous = [{ chapterIndex: 9, text: '完全无关的一段收尾。' }];
    expect(inspectDuplicateText('陈默把本子合上，走出了店门。', previous)).toEqual([]);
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
    expect(prompt).toContain('只重写给出的最后段落');
    expect(prompt).toContain('温柚把合同压在水杯下面');
    expect(prompt).toContain('无钩子章用省略号吊胃口');
  });
});
