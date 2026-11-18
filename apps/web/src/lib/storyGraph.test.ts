import { describe, expect, it } from 'vitest';
import type { StoryNode } from './types';
import {
  autoLayout, computeStats, defaultTimeEdges, filterNodes, storyCsv, DEFAULT_FILTERS,
} from './storyGraph';

function node(index: number, overrides: Partial<StoryNode> = {}): StoryNode {
  return {
    chapterIndex: index,
    chapterId: `ch-${index}`,
    volumeIndex: Math.ceil(index / 2),
    title: `第${index}章`,
    status: 'planned',
    wordCount: 0,
    task: `任务${index}`,
    goal: `任务${index}`,
    endingMode: null,
    endingNote: null,
    relationship: null,
    characters: [],
    clues: [],
    scenes: [],
    hook: null,
    conflictLevel: null,
    structured: false,
    hasChapter: false,
    updatedAt: null,
    ...overrides,
  };
}

describe('故事进度工具', () => {
  it('自动布局按四区章节列顺序排列', () => {
    const positions = autoLayout([node(1), node(2), node(3)]);
    expect(positions['1']).toEqual({ x: 30, y: 100 });
    expect(positions['2']).toEqual({ x: 30, y: 400 });
    expect(positions['3']).toEqual({ x: 30, y: 700 });
  });

  it('筛选状态/人物/线索/钩子', () => {
    const nodes = [
      node(1, { status: 'generated', characters: ['陈默'], clues: ['账本'], hook: { intensity: 2, kind: 'threat', note: '门外有人', tied_to: '陈默' } }),
      node(2, { status: 'planned' }),
    ];
    expect(filterNodes(nodes, { ...DEFAULT_FILTERS, status: 'generated' })).toHaveLength(1);
    expect(filterNodes(nodes, { ...DEFAULT_FILTERS, character: '陈默' })).toHaveLength(1);
    expect(filterNodes(nodes, { ...DEFAULT_FILTERS, clue: '账本' })).toHaveLength(1);
    expect(filterNodes(nodes, { ...DEFAULT_FILTERS, hook: 'strong' })).toHaveLength(1);
    expect(filterNodes(nodes, { ...DEFAULT_FILTERS, hook: 'none' })).toHaveLength(1);
  });

  it('统计与 CSV 包含目标/落点/人物/线索', () => {
    const nodes = [
      node(1, { status: 'generated', wordCount: 2000, endingNote: '他把账本收好', characters: ['陈默'], clues: ['账本'] }),
      node(2, { status: 'needs_review', wordCount: 1000 }),
    ];
    expect(computeStats(nodes)).toMatchObject({ total: 2, generated: 1, needsReview: 1, words: 3000 });
    const csv = storyCsv(nodes, '测试书');
    expect(csv).toContain('章号');
    expect(csv).toContain('他把账本收好');
    expect(csv).toContain('陈默');
  });

  it('默认时间线不重复手动边', () => {
    const nodes = [node(1), node(2)];
    const manual = [{ id: 'm', source: 1, target: 2, type: 'time' as const }];
    expect(defaultTimeEdges(nodes, manual)).toEqual([]);
    expect(defaultTimeEdges(nodes, [])).toHaveLength(1);
  });
});
