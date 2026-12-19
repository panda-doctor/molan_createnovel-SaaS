import { Router } from 'express';
import { z } from 'zod';
import {
  buildStoryCheckPrompt,
  parseStoryCheck,
  type ChapterBeat,
  type StoryCheckIssue,
} from '@novel/engine';
import { requireAuth } from '../auth';
import { exec, many, now, one, parseJson, uid } from '../db';
import { asyncHandler } from '../http';
import { callLlm } from '../llm';
import { LLM_BUDGETS } from '../llm-budgets';
import { apiKeyFor } from '../generation';
import { rateLimit } from '../rate-limit';
import { profileBlockFor, profileFromRow } from '../writing-profile';

export const storyGraphRouter = Router();
storyGraphRouter.use(requireAuth);

type BookRow = {
  id: string; user_id: string; title: string; total_chapters: number; volume_size: number;
  story_graph_json: string | null; updated_at: string;
  writing_profile_json?: string | null;
};
type VolumeRow = {
  volume_index: number; title: string; theme: string; chapter_plan: string; chapter_beats: string | null;
};
type ChapterRow = {
  id: string; chapter_index: number; volume_index: number; title: string; status: string;
  word_count: number; updated_at: string;
};

type EdgeType = 'causal' | 'time' | 'foreshadow' | 'subplot';
interface StoryEdge {
  id: string;
  source: number;
  target: number;
  type: EdgeType;
  label?: string;
}
interface StoryGraph {
  version: 1;
  positions: Record<string, { x: number; y: number }>;
  edges: StoryEdge[];
}

interface StoryNode {
  chapterIndex: number;
  chapterId: string | null;
  volumeIndex: number;
  title: string;
  status: string;
  task: string;
  goal: string;
  endingMode: string | null;
  endingNote: string | null;
  relationship: ChapterBeat['relationship_change'] | null;
  characters: string[];
  clues: string[];
  scenes: string[];
  hook: ChapterBeat['hook'];
  conflictLevel: number | null;
  structured: boolean;
  hasChapter: boolean;
  updatedAt: string | null;
  wordCount: number;
}

const EDGE_TYPES: EdgeType[] = ['causal', 'time', 'foreshadow', 'subplot'];
const EMPTY_GRAPH: StoryGraph = { version: 1, positions: {}, edges: [] };

function ownBook(userId: string, bookId: string): BookRow | undefined {
  return one<BookRow>('SELECT * FROM books WHERE id = ? AND user_id = ?', bookId, userId);
}

function parseGraph(raw: string | null): StoryGraph {
  const value = parseJson<Partial<StoryGraph>>(raw, {});
  const positions: StoryGraph['positions'] = {};
  for (const [key, pos] of Object.entries(value.positions ?? {})) {
    if (!/^\d+$/.test(key) || !pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') continue;
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
    positions[key] = { x: Math.round(pos.x), y: Math.round(pos.y) };
  }
  const edges: StoryEdge[] = [];
  const seen = new Set<string>();
  for (const edge of value.edges ?? []) {
    if (!edge || !Number.isInteger(edge.source) || !Number.isInteger(edge.target)) continue;
    if (!EDGE_TYPES.includes(edge.type as EdgeType)) continue;
    const key = `${edge.source}:${edge.target}:${edge.type}`;
    if (edge.source === edge.target || seen.has(key)) continue;
    seen.add(key);
    edges.push({
      id: typeof edge.id === 'string' && edge.id ? edge.id : `e-${edge.source}-${edge.target}-${edge.type}`,
      source: edge.source,
      target: edge.target,
      type: edge.type as EdgeType,
      ...(typeof edge.label === 'string' && edge.label ? { label: edge.label.slice(0, 80) } : {}),
    });
  }
  return { version: 1, positions, edges };
}

function loadGraphData(userId: string, bookId: string) {
  const book = ownBook(userId, bookId);
  if (!book) return null;

  const volumes = many<VolumeRow>(
    'SELECT volume_index, title, theme, chapter_plan, chapter_beats FROM volumes WHERE book_id = ? ORDER BY volume_index',
    book.id,
  );
  const chapterRows = many<ChapterRow>(
    `SELECT id, chapter_index, volume_index, title, status, word_count, updated_at
       FROM chapters WHERE book_id = ? ORDER BY chapter_index`,
    book.id,
  );
  const chapterMap = new Map(chapterRows.map((row) => [row.chapter_index, row]));
  const planByIndex: Record<string, string> = {};
  const beatByIndex: Record<string, ChapterBeat> = {};
  for (const volume of volumes) {
    Object.assign(planByIndex, parseJson<Record<string, string>>(volume.chapter_plan, {}));
    Object.assign(beatByIndex, parseJson<Record<string, ChapterBeat>>(volume.chapter_beats, {}));
  }

  const nodes: StoryNode[] = [];
  let generated = 0;
  let needsReview = 0;
  let approved = 0;
  let planned = 0;
  let words = 0;

  for (let index = 1; index <= book.total_chapters; index += 1) {
    const chapter = chapterMap.get(index);
    const beat = beatByIndex[String(index)];
    const volumeIndex = Math.floor((index - 1) / book.volume_size) + 1;
    const status = chapter?.status ?? 'planned';
    if (status === 'generated') generated += 1;
    else if (status === 'needs_review') needsReview += 1;
    else if (status === 'approved') approved += 1;
    else planned += 1;
    words += chapter?.word_count ?? 0;

    const relationship = beat?.relationship_change ?? null;
    const characters = beat?.characters?.length
      ? beat.characters
      : relationship?.characters ?? [];
    const clues = beat?.clues?.length
      ? beat.clues
      : beat?.hook?.note ? [beat.hook.note] : [];
    const task = beat?.task || planByIndex[String(index)] || '';

    nodes.push({
      chapterIndex: index,
      chapterId: chapter?.id ?? null,
      volumeIndex,
      title: chapter?.title || `第${index}章`,
      status,
      wordCount: chapter?.word_count ?? 0,
      task,
      goal: task,
      endingMode: beat?.ending.mode ?? null,
      endingNote: beat?.ending.note ?? null,
      relationship,
      characters,
      clues,
      scenes: beat?.scenes ?? [],
      hook: beat?.hook ?? null,
      conflictLevel: beat?.conflict_level ?? null,
      structured: Boolean(beat),
      hasChapter: Boolean(chapter),
      updatedAt: chapter?.updated_at ?? null,
    });
  }

  return {
    book: {
      id: book.id, title: book.title, totalChapters: book.total_chapters,
      volumeSize: book.volume_size, updatedAt: book.updated_at,
    },
    volumes: volumes.map((volume) => ({
      volumeIndex: volume.volume_index,
      title: volume.title,
      theme: volume.theme,
      plannedChapters: Object.keys(parseJson<Record<string, string>>(volume.chapter_plan, {})).length,
    })),
    nodes,
    graph: parseGraph(book.story_graph_json),
    stats: { total: book.total_chapters, generated, needsReview, approved, planned, words },
  };
}

storyGraphRouter.get('/:id/story-graph', (req, res) => {
  const data = loadGraphData(req.user!.id, req.params.id);
  if (!data) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  res.json(data);
});

const positionSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
const edgeSchema = z.object({
  id: z.string().max(80).optional(),
  source: z.number().int(),
  target: z.number().int(),
  type: z.enum(['causal', 'time', 'foreshadow', 'subplot']),
  label: z.string().max(80).optional(),
});
const graphSchema = z.object({
  version: z.literal(1).optional(),
  positions: z.record(z.string(), positionSchema).default({}),
  edges: z.array(edgeSchema).max(2000).default([]),
});

storyGraphRouter.put('/:id/story-graph', (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const parsed = graphSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const positions: StoryGraph['positions'] = {};
  for (const [key, pos] of Object.entries(parsed.data.positions)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 1 || index > book.total_chapters) {
      res.status(400).json({ error: 'invalid_input', message: `章号 ${key} 超出范围` });
      return;
    }
    if (Math.abs(pos.x) > 100_000 || Math.abs(pos.y) > 100_000) {
      res.status(400).json({ error: 'invalid_input', message: `第 ${key} 章坐标超出范围` });
      return;
    }
    positions[key] = { x: Math.round(pos.x), y: Math.round(pos.y) };
  }

  const edges: StoryEdge[] = [];
  const seen = new Set<string>();
  for (const edge of parsed.data.edges) {
    if (edge.source < 1 || edge.source > book.total_chapters || edge.target < 1 || edge.target > book.total_chapters) {
      res.status(400).json({ error: 'invalid_input', message: '连线章号超出范围' });
      return;
    }
    if (edge.source === edge.target) {
      res.status(400).json({ error: 'invalid_input', message: '不能连接同一章' });
      return;
    }
    const key = `${edge.source}:${edge.target}:${edge.type}`;
    if (seen.has(key)) {
      res.status(400).json({ error: 'invalid_input', message: '存在重复连线' });
      return;
    }
    seen.add(key);
    edges.push({
      id: edge.id || uid(),
      source: edge.source,
      target: edge.target,
      type: edge.type,
      ...(edge.label ? { label: edge.label } : {}),
    });
  }

  const graph: StoryGraph = { version: 1, positions, edges };
  exec(
    'UPDATE books SET story_graph_json = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(graph), now(), book.id,
  );
  res.json({ ok: true, graph });
});

const checkSchema = z.object({ volumeIndex: z.number().int().min(1).optional() }).default({});

function deterministicIssues(nodes: StoryNode[], edges: StoryEdge[]): StoryCheckIssue[] {
  const issues: StoryCheckIssue[] = [];
  const sorted = [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex);
  for (const node of sorted) {
    if (node.hasChapter && !node.structured) {
      issues.push({
        severity: 'P1', chapter: node.chapterIndex, type: 'causal',
        problem: '已生成章节没有结构化节拍，无法核对关系变化与结尾落点',
        suggestion: '为该卷补充节拍或在卷蓝图里重新生成计划',
      });
    }
  }
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const next = sorted[i];
    if (prev.endingMode && next.endingMode && prev.endingMode === next.endingMode) {
      issues.push({
        severity: 'P2', chapter: next.chapterIndex, type: 'hook',
        problem: `与上一章使用同一种结尾方式（${next.endingMode}）`,
        suggestion: '改用物件、日常决定或静场等不同收束方式',
      });
    }
  }
  const strong = sorted.filter((node) => node.hook?.intensity === 2);
  if (strong.length > Math.ceil(sorted.length / 4) + 1) {
    issues.push({
      severity: 'P1', chapter: null, type: 'hook',
      problem: `强钩子 ${strong.length} 个，超过本范围上限`,
      suggestion: '把部分强钩子降为轻伏笔或改为自然收束',
    });
  }
  for (const edge of edges) {
    if (edge.type === 'foreshadow' && edge.target < edge.source) {
      issues.push({
        severity: 'P1', chapter: edge.target, type: 'clue',
        problem: `伏笔连线指向更早的章（${edge.source}→${edge.target}）`,
        suggestion: '伏笔应从埋设章指向回收章',
      });
    }
  }
  if (edges.length > 0) {
    const incoming = new Set(edges.map((edge) => edge.target));
    const outgoing = new Set(edges.map((edge) => edge.source));
    for (const node of sorted.slice(1)) {
      const index = node.chapterIndex;
      if (!incoming.has(index) && !outgoing.has(index)) {
        issues.push({
          severity: 'P2', chapter: index, type: 'causal',
          problem: '节点没有任何手动连线',
          suggestion: '确认它是否游离于主线；必要时补因果或支线',
        });
      }
    }
  }
  return issues;
}

storyGraphRouter.post('/:id/story-graph/check', rateLimit({ windowMs: 60_000, max: 5 }), asyncHandler(async (req, res) => {
  const book = ownBook(req.user!.id, req.params.id);
  if (!book) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }
  const parsed = checkSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const data = loadGraphData(req.user!.id, book.id);
  if (!data) {
    res.status(404).json({ error: 'not_found', message: '书籍不存在' });
    return;
  }

  const volumeIndex = parsed.data.volumeIndex;
  const scoped = volumeIndex
    ? data.nodes.filter((node) => Number(node.volumeIndex) === volumeIndex)
    : data.nodes;
  const limited = scoped.slice(0, 60);
  const ids = new Set(limited.map((node) => node.chapterIndex));
  const edges = data.graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  const issues = deterministicIssues(limited, edges);

  let aiAvailable = false;
  let summary = issues.length ? `发现 ${issues.length} 个结构问题` : '未发现明显结构问题';
  let score = Math.max(0, 100 - issues.length * 8);
  try {
    const key = apiKeyFor(req.user!.id);
    const result = await callLlm({
      userId: req.user!.id,
      apiKey: key,
      prompt: buildStoryCheckPrompt({
        bookTitle: data.book.title,
        volumeIndex,
        nodes: limited,
        edges,
        writingProfileBlock: profileBlockFor(profileFromRow(book)),
      }),
      temperature: 0.2,
      maxTokens: LLM_BUDGETS.storyCheck,
      timeoutMs: 120_000,
      json: true,
      mock: () => JSON.stringify({ score, summary, issues }),
    });
    const check = parseStoryCheck(result.content);
    if (check) {
      aiAvailable = !result.mock;
      summary = check.summary || summary;
      score = check.score;
      issues.push(...check.issues.map((issue) => ({ ...issue, type: issue.type, chapter: issue.chapter })));
    }
  } catch {
    // AI 检查是增强项：无 Key/超时/解析失败都保留确定性结果
  }

  res.json({ ok: true, aiAvailable, score, summary, issues: issues.slice(0, 24) });
}));
