import { describe, expect, it } from 'vitest';
import { buildStoryCheckPrompt, parseStoryCheck } from './story-check';

describe('故事结构检查', () => {
  it('解析合法 JSON，夹带解释也能截取', () => {
    const parsed = parseStoryCheck('说明\n{"score":88,"summary":"整体成立","issues":[{"severity":"P1","chapter":3,"type":"clue","problem":"伏笔未回收","suggestion":"第8章回收"}]}\n结束');
    expect(parsed?.score).toBe(88);
    expect(parsed?.issues[0]).toMatchObject({ severity: 'P1', chapter: 3, type: 'clue' });
  });

  it('非法 JSON 返回 null', () => {
    expect(parseStoryCheck('没有 JSON')).toBeNull();
  });

  it('提示词包含节点、连线与输出约束', () => {
    const prompt = buildStoryCheckPrompt({
      bookTitle: '账本',
      volumeIndex: 1,
      nodes: [{
        chapterIndex: 1, title: '发现账本', status: 'generated', task: '陈默发现账本',
        relationship: { characters: ['陈默', '林小夏'], from: '试探', to: '并肩' },
        endingMode: 'action', endingNote: '他把账本塞进书包', hook: null, clues: ['旧账本'], conflictLevel: 1,
      }],
      edges: [{ source: 1, target: 2, type: 'causal' }],
    });
    expect(prompt).toContain('【节点】');
    expect(prompt).toContain('【连线】');
    expect(prompt).toContain('"score"');
    expect(prompt).toContain('陈默发现账本');
  });
});
