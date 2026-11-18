import type { StoryNode } from './types';

export interface MindmapChapter {
  node: StoryNode;
  x: number;
  y: number;
  /** 与上一章同一种结尾方式 */
  repeatEnding: boolean;
  /** 与上一章同类型/同强度的钩子 */
  repeatHook: boolean;
}

export interface MindmapVolume {
  volumeIndex: number;
  title: string;
  x: number;
  y: number;
  expanded: boolean;
  total: number;
  chapters: MindmapChapter[];
  counts: { generated: number; needsReview: number; approved: number; planned: number };
}

export interface MindmapLayout {
  root: { x: number; y: number };
  width: number;
  height: number;
  volumes: MindmapVolume[];
  edges: Array<{ id: string; source: string; target: string }>;
}

const ROOT_X = 0;
const VOLUME_X = 300;
const CHAPTER_X = 620;
const VOLUME_GAP = 20;
const CHAPTER_GAP = 86;

/**
 * 书→卷→章的思维导图布局。折叠卷只占一个卷节点高度，章节完全不渲染，
 * 避免 600 章一次性铺开造成信息噪声。
 */
export function layoutMindmap(
  nodes: StoryNode[],
  opts: { expandedVolumes: Set<number>; volumeTitles?: Map<number, string> },
): MindmapLayout {
  const sorted = [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex);
  const groups = new Map<number, StoryNode[]>();
  for (const node of sorted) {
    const list = groups.get(node.volumeIndex) ?? [];
    list.push(node);
    groups.set(node.volumeIndex, list);
  }

  let cursor = 60;
  let previous: StoryNode | null = null;
  const volumes: MindmapVolume[] = [];

  for (const [volumeIndex, chapters] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const expanded = opts.expandedVolumes.has(volumeIndex);
    const counts = { generated: 0, needsReview: 0, approved: 0, planned: 0 };
    const chapterNodes: MindmapChapter[] = [];

    for (const [index, node] of chapters.entries()) {
      if (node.status === 'generated') counts.generated += 1;
      else if (node.status === 'needs_review') counts.needsReview += 1;
      else if (node.status === 'approved') counts.approved += 1;
      else counts.planned += 1;

      const repeatEnding = Boolean(previous?.endingMode && node.endingMode && previous.endingMode === node.endingMode);
      const repeatHook = Boolean(
        previous?.hook && node.hook
        && previous.hook.kind === node.hook.kind
        && previous.hook.intensity === node.hook.intensity,
      );
      previous = node;

      if (expanded) {
        chapterNodes.push({
          node,
          x: CHAPTER_X,
          y: cursor + 80 + index * CHAPTER_GAP,
          repeatEnding,
          repeatHook,
        });
      }
    }

    volumes.push({
      volumeIndex,
      title: opts.volumeTitles?.get(volumeIndex) || `第 ${volumeIndex} 卷`,
      x: VOLUME_X,
      y: cursor,
      expanded,
      total: chapters.length,
      chapters: chapterNodes,
      counts,
    });
    cursor += (expanded ? 80 + chapters.length * CHAPTER_GAP : 74) + VOLUME_GAP;
  }

  const height = Math.max(320, cursor);
  const edges: MindmapLayout['edges'] = [];
  for (const volume of volumes) {
    edges.push({
      id: `mind-root-${volume.volumeIndex}`,
      source: 'root',
      target: `volume-${volume.volumeIndex}`,
    });
    for (const chapter of volume.chapters) {
      edges.push({
        id: `mind-${volume.volumeIndex}-${chapter.node.chapterIndex}`,
        source: `volume-${volume.volumeIndex}`,
        target: String(chapter.node.chapterIndex),
      });
    }
  }

  return {
    root: { x: ROOT_X, y: Math.max(80, height / 2 - 40) },
    width: CHAPTER_X + 260,
    height,
    volumes,
    edges,
  };
}
