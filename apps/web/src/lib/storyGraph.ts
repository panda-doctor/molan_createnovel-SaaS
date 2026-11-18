import type {
  ChapterStatus, StoryEdge, StoryEdgeType, StoryNode, StoryHookKind,
} from './types';

export interface StoryFilters {
  volumeIndex: number | 'all';
  status: ChapterStatus | 'all';
  hook: 'all' | 'none' | 'light' | 'strong';
  character: string;
  clue: string;
  q: string;
}

export const DEFAULT_FILTERS: StoryFilters = {
  volumeIndex: 'all',
  status: 'all',
  hook: 'all',
  character: '',
  clue: '',
  q: '',
};

export const STATUS_LABEL: Record<ChapterStatus, string> = {
  planned: '计划中',
  generated: '已生成',
  needs_review: '待复审',
  approved: '已通过',
};

export const STATUS_COLOR: Record<ChapterStatus, string> = {
  planned: '#9ca3af',
  generated: '#2f8f6b',
  needs_review: '#c98a2e',
  approved: '#0f766e',
};

export const EDGE_LABEL: Record<StoryEdgeType, string> = {
  causal: '因果',
  time: '时间',
  foreshadow: '伏笔',
  subplot: '支线',
};

export const EDGE_COLOR: Record<StoryEdgeType, string> = {
  causal: '#d97706',
  time: '#94a3b8',
  foreshadow: '#8b5cf6',
  subplot: '#2563eb',
};

export const HOOK_KIND_LABEL: Record<StoryHookKind, string> = {
  information: '信息',
  threat: '威胁',
  decision: '决定',
  reversal: '反转',
};

export function nodeCharacters(node: StoryNode): string[] {
  if (node.characters?.length) return node.characters;
  return node.relationship?.characters ?? [];
}

export function nodeClues(node: StoryNode): string[] {
  return node.clues ?? [];
}

export function hookLabel(node: StoryNode): string {
  if (!node.hook) return '无钩子';
  return `${node.hook.intensity === 2 ? '强悬念' : '轻伏笔'} · ${HOOK_KIND_LABEL[node.hook.kind] ?? node.hook.kind}`;
}

/** 卷为行、章为列；返回的位置只用于没有手动坐标的节点。 */
export function autoLayout(nodes: StoryNode[]): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  const volumeFirst = new Map<number, number>();
  for (const node of [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex)) {
    if (!volumeFirst.has(node.volumeIndex)) volumeFirst.set(node.volumeIndex, node.chapterIndex);
    const offset = node.chapterIndex - (volumeFirst.get(node.volumeIndex) ?? node.chapterIndex);
    positions[String(node.chapterIndex)] = {
      x: 80 + offset * 240,
      y: 80 + (node.volumeIndex - 1) * 210,
    };
  }
  return positions;
}

export function filterNodes(nodes: StoryNode[], filters: StoryFilters): StoryNode[] {
  const q = filters.q.trim().toLowerCase();
  return nodes.filter((node) => {
    if (filters.volumeIndex !== 'all' && node.volumeIndex !== filters.volumeIndex) return false;
    if (filters.status !== 'all' && node.status !== filters.status) return false;
    if (filters.hook === 'none' && node.hook) return false;
    if (filters.hook === 'light' && node.hook?.intensity !== 1) return false;
    if (filters.hook === 'strong' && node.hook?.intensity !== 2) return false;
    if (filters.character && !nodeCharacters(node).includes(filters.character)) return false;
    if (filters.clue && !nodeClues(node).includes(filters.clue)) return false;
    if (q) {
      const text = [node.title, node.task, node.endingNote, ...nodeCharacters(node), ...nodeClues(node)]
        .join(' ').toLowerCase();
      if (!text.includes(q)) return false;
    }
    return true;
  });
}

export function computeStats(nodes: StoryNode[]) {
  return {
    total: nodes.length,
    generated: nodes.filter((node) => node.status === 'generated').length,
    needsReview: nodes.filter((node) => node.status === 'needs_review').length,
    approved: nodes.filter((node) => node.status === 'approved').length,
    planned: nodes.filter((node) => node.status === 'planned').length,
    words: nodes.reduce((sum, node) => sum + node.wordCount, 0),
  };
}

/** 默认时间线只连接相邻章；手动边同源同目标同类型时优先保留手动边。 */
export function defaultTimeEdges(nodes: StoryNode[], manual: StoryEdge[]): StoryEdge[] {
  const manualKeys = new Set(manual.map((edge) => `${edge.source}:${edge.target}:${edge.type}`));
  const sorted = [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex);
  const edges: StoryEdge[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const source = sorted[i - 1].chapterIndex;
    const target = sorted[i].chapterIndex;
    const key = `${source}:${target}:time`;
    if (manualKeys.has(key)) continue;
    edges.push({ id: `time-${source}-${target}`, source, target, type: 'time' });
  }
  return edges;
}

function csvCell(value: unknown): string {
  const text = String(value ?? '').replace(/"/g, '""');
  return `"${text}"`;
}

export function storyCsv(nodes: StoryNode[], bookTitle: string): string {
  const header = ['章号', '卷', '标题', '状态', '字数', '目标', '落点', '人物', '线索', '钩子', '冲突等级'];
  const rows = [...nodes]
    .sort((a, b) => a.chapterIndex - b.chapterIndex)
    .map((node) => [
      node.chapterIndex,
      node.volumeIndex,
      node.title,
      STATUS_LABEL[node.status],
      node.wordCount,
      node.task || node.goal,
      node.endingNote ?? '',
      nodeCharacters(node).join('、'),
      nodeClues(node).join('、'),
      hookLabel(node),
      node.conflictLevel ?? '',
    ]);
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function downloadText(filename: string, content: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function safeFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || '故事进度';
}
