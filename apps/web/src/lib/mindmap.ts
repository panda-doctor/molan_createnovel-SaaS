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
  counts: {
    generated: number; needsReview: number; approved: number; planned: number;
    strong: number; light: number; none: number; repeat: number;
  };
}

export interface MindmapMore {
  volumeIndex: number;
  x: number;
  y: number;
  hidden: number;
}

export interface MindmapLayout {
  root: { x: number; y: number };
  width: number;
  height: number;
  volumes: MindmapVolume[];
  more: MindmapMore[];
  edges: Array<{ id: string; source: string; target: string }>;
}

const ROOT_X = 0;
const VOLUME_X = 300;
const CHAPTER_X = 620;
const CHAPTER_GAP = 300;
const CHAPTER_HEIGHT = 108;
const ROW_GAP = 30;

/**
 * 书→卷→章：每卷占一行，章节在同一行从左到右排列（车厢链）。
 * 折叠卷只保留卷节点；展开卷的章节不换行，画布通过平移查看整列。
 */
export function layoutMindmap(
  nodes: StoryNode[],
  opts: { expandedVolumes: Set<number>; volumeTitles?: Map<number, string>; chapterLimit?: number | 'all' },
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
  const more: MindmapMore[] = [];
  const chapterLimit = opts.chapterLimit ?? 6;
  const limits = chapterLimit === 'all' ? Infinity : Math.max(1, chapterLimit);

  for (const [volumeIndex, chapters] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const expanded = opts.expandedVolumes.has(volumeIndex);
    const counts = {
      generated: 0, needsReview: 0, approved: 0, planned: 0,
      strong: 0, light: 0, none: 0, repeat: 0,
    };
    const visibleChapters: MindmapChapter[] = [];

    for (const node of chapters) {
      if (node.status === 'generated') counts.generated += 1;
      else if (node.status === 'needs_review') counts.needsReview += 1;
      else if (node.status === 'approved') counts.approved += 1;
      else counts.planned += 1;
      if (node.hook?.intensity === 2) counts.strong += 1;
      else if (node.hook?.intensity === 1) counts.light += 1;
      else counts.none += 1;

      const repeatEnding = Boolean(previous?.endingMode && node.endingMode && previous.endingMode === node.endingMode);
      const repeatHook = Boolean(
        previous?.hook && node.hook
        && previous.hook.kind === node.hook.kind
        && previous.hook.intensity === node.hook.intensity,
      );
      if (repeatEnding || repeatHook) counts.repeat += 1;
      previous = node;

      if (expanded && visibleChapters.length < limits) {
        visibleChapters.push({
          node,
          x: CHAPTER_X + visibleChapters.length * CHAPTER_GAP,
          y: cursor,
          repeatEnding,
          repeatHook,
        });
      }
    }

    if (expanded && visibleChapters.length < chapters.length) {
      more.push({
        volumeIndex,
        x: CHAPTER_X + visibleChapters.length * CHAPTER_GAP,
        y: cursor,
        hidden: chapters.length - visibleChapters.length,
      });
    }

    volumes.push({
      volumeIndex,
      title: opts.volumeTitles?.get(volumeIndex) || `第 ${volumeIndex} 卷`,
      x: VOLUME_X,
      y: cursor + 8,
      expanded,
      total: chapters.length,
      chapters: visibleChapters,
      counts,
    });
    cursor += (expanded ? CHAPTER_HEIGHT : 96) + ROW_GAP;
  }

  const height = Math.max(320, cursor);
  const edges: MindmapLayout['edges'] = [];
  for (const volume of volumes) {
    edges.push({
      id: `mind-root-${volume.volumeIndex}`,
      source: 'root',
      target: `volume-${volume.volumeIndex}`,
    });
    volume.chapters.forEach((chapter, index) => {
      edges.push({
        id: index === 0 ? `mind-volume-${volume.volumeIndex}-${chapter.node.chapterIndex}` : `mind-chain-${volume.volumeIndex}-${chapter.node.chapterIndex}`,
        source: index === 0 ? `volume-${volume.volumeIndex}` : String(volume.chapters[index - 1].node.chapterIndex),
        target: String(chapter.node.chapterIndex),
      });
    });
    const moreNode = more.find((item) => item.volumeIndex === volume.volumeIndex);
    if (moreNode) {
      edges.push({
        id: `mind-more-${volume.volumeIndex}`,
        source: volume.chapters.length
          ? String(volume.chapters[volume.chapters.length - 1].node.chapterIndex)
          : `volume-${volume.volumeIndex}`,
        target: `more-${volume.volumeIndex}`,
      });
    }
  }

  const maxChapterX = Math.max(
    CHAPTER_X,
    ...volumes.map((volume) => CHAPTER_X + Math.max(0, volume.total - 1) * CHAPTER_GAP),
  );

  return {
    root: { x: ROOT_X, y: Math.max(80, height / 2 - 40) },
    width: maxChapterX + 270,
    height,
    volumes,
    more,
    edges,
  };
}
