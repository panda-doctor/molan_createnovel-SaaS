/** 故事结构检查：把节点/连线压成紧凑摘要交给审稿模型，输出可定位到章节的问题。 */

export interface StoryCheckNode {
  chapterIndex: number;
  title: string;
  status: string;
  task: string;
  relationship?: { characters: string[]; from: string; to: string } | null;
  endingMode?: string | null;
  endingNote?: string | null;
  hook?: { intensity: number; kind: string; note: string; tied_to: string } | null;
  clues?: string[];
  conflictLevel?: number | null;
}

export interface StoryCheckEdge {
  source: number;
  target: number;
  type: string;
  label?: string;
}

export interface StoryCheckIssue {
  severity: 'P0' | 'P1' | 'P2';
  chapter: number | null;
  type: 'causal' | 'character' | 'clue' | 'hook' | 'pacing';
  problem: string;
  suggestion: string;
}

export interface StoryCheckResult {
  score: number;
  summary: string;
  issues: StoryCheckIssue[];
}

export function buildStoryCheckPrompt(args: {
  bookTitle: string;
  volumeIndex?: number;
  nodes: StoryCheckNode[];
  edges: StoryCheckEdge[];
  writingProfileBlock?: string;
}): string {
  const { bookTitle, volumeIndex, nodes, edges } = args;
  const compactNodes = nodes.slice(0, 60).map((node) => ({
    ch: node.chapterIndex,
    status: node.status,
    task: node.task,
    rel: node.relationship,
    conflict: node.conflictLevel,
    ending: node.endingMode ? `${node.endingMode}:${node.endingNote ?? ''}` : undefined,
    hook: node.hook,
    clues: node.clues,
  }));
  return [
    `你是长篇网文结构编辑。检查《${bookTitle}》${volumeIndex ? `第${volumeIndex}卷` : '当前范围'}的章节结构。`,
    '只判断结构问题：因果断裂、时间矛盾、人物动机/关系跳变、线索埋设未回收、钩子同型或强度失序、支线悬空。不要做文笔点评。',
    ...(args.writingProfileBlock ? [args.writingProfileBlock] : []),
    `【节点】${JSON.stringify(compactNodes)}`,
    `【连线】${JSON.stringify(edges.slice(0, 120))}`,
    `严格只输出 JSON：{"score":0-100,"summary":"一句话总评","issues":[{"severity":"P0|P1|P2","chapter":章号或null,"type":"causal|character|clue|hook|pacing","problem":"具体问题","suggestion":"具体改法"}]}。最多 12 条，按严重度排序。`,
  ].join('\n\n');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseStoryCheck(raw: string): StoryCheckResult | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const score = typeof obj.score === 'number' && Number.isFinite(obj.score)
      ? Math.max(0, Math.min(100, Math.round(obj.score)))
      : 60;
    const summary = typeof obj.summary === 'string' ? obj.summary.slice(0, 300) : '';
    const issues = Array.isArray(obj.issues)
      ? obj.issues.filter(isRecord).slice(0, 12).map((issue) => {
        const severity: StoryCheckIssue['severity'] = issue.severity === 'P0' || issue.severity === 'P1' ? issue.severity : 'P2';
        return {
          severity,
          chapter: typeof issue.chapter === 'number' && Number.isFinite(issue.chapter)
            ? Math.trunc(issue.chapter)
            : null,
          type: ['causal', 'character', 'clue', 'hook', 'pacing'].includes(String(issue.type))
            ? issue.type as StoryCheckIssue['type']
            : 'pacing' as StoryCheckIssue['type'],
          problem: typeof issue.problem === 'string' ? issue.problem.slice(0, 300) : '',
          suggestion: typeof issue.suggestion === 'string' ? issue.suggestion.slice(0, 300) : '',
        };
      }).filter((issue) => issue.problem)
      : [];
    return { score, summary, issues };
  } catch {
    return null;
  }
}
