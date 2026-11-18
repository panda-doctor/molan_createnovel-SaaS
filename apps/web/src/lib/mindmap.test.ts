import { describe, expect, it } from 'vitest';
import type { StoryNode } from './types';
import { layoutMindmap } from './mindmap';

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
    endingMode: 'action',
    endingNote: '落点',
    relationship: null,
    characters: [],
    clues: [],
    scenes: [],
    hook: null,
    conflictLevel: null,
    structured: true,
    hasChapter: false,
    updatedAt: null,
    ...overrides,
  };
}

describe('思维导图布局', () => {
  it('只渲染展开卷的章节，折叠卷保留总数', () => {
    const layout = layoutMindmap(
      [node(1), node(2), node(3)],
      { expandedVolumes: new Set([1]), volumeTitles: new Map([[1, '第一卷'], [2, '第二卷']]) },
    );
    expect(layout.volumes).toHaveLength(2);
    expect(layout.volumes[0].chapters).toHaveLength(2);
    expect(layout.volumes[1].chapters).toHaveLength(0);
    expect(layout.volumes[1].total).toBe(1);
    expect(layout.volumes[1].title).toBe('第二卷');
    expect(layout.edges.filter((edge) => edge.source === 'volume-1')).toHaveLength(1);
    expect(layout.edges.filter((edge) => edge.id.startsWith('mind-chain-'))).toHaveLength(1);
    expect(layout.volumes[0].chapters[0].y).toBe(layout.volumes[0].chapters[1].y);
    expect(layout.volumes[0].chapters[1].x).toBeGreaterThan(layout.volumes[0].chapters[0].x);
  });

  it('识别同款结尾与同类型钩子', () => {
    const hook = { intensity: 2 as const, kind: 'threat' as const, note: '门外有人', tied_to: '陈默' };
    const layout = layoutMindmap(
      [
        node(1, { endingMode: 'action', hook }),
        node(2, { endingMode: 'action', hook: { ...hook, note: '窗外有人' } }),
      ],
      { expandedVolumes: new Set([1]) },
    );
    expect(layout.volumes[0].chapters[1].repeatEnding).toBe(true);
    expect(layout.volumes[0].chapters[1].repeatHook).toBe(true);
  });

  it('根节点位于可见内容垂直中心', () => {
    const layout = layoutMindmap([node(1), node(2)], { expandedVolumes: new Set([1]) });
    expect(layout.root.x).toBe(0);
    expect(layout.root.y).toBeGreaterThan(0);
    expect(layout.root.y).toBeLessThan(layout.height);
  });
});
