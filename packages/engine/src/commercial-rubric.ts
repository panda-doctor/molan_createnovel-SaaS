/**
 * 商业质量 Rubric（独立于章节审稿）。
 * 章节 QC 判断能否达到生产标准；商业评审只回答“是否有投稿竞争力”，不作为自动重写硬门。
 */
import type { WritingProfile } from './writing-profile';

export const COMMERCIAL_RUBRIC_VERSION = 'v1';

export const COMMERCIAL_DIMENSIONS = [
  { id: 'market_position', label: '市场定位', weight: 15 },
  { id: 'opening_appeal', label: '开篇吸引力', weight: 20 },
  { id: 'core_setting', label: '核心设定', weight: 15 },
  { id: 'protagonist', label: '主角塑造', weight: 15 },
  { id: 'narrative_quality', label: '叙事质量', weight: 15 },
  { id: 'commercial_potential', label: '商业潜力', weight: 10 },
  { id: 'reading_experience', label: '阅读体验', weight: 10 },
] as const;

export interface CommercialIssue {
  dimension: string;
  severity: 'P0' | 'P1' | 'P2';
  problem: string;
  suggestion: string;
}

export interface CommercialReviewResult {
  score: number;
  summary: string;
  scores: Record<string, number>;
  issues: CommercialIssue[];
}

export function buildCommercialReviewPrompt(args: {
  bookTitle: string;
  genre: string;
  profile?: WritingProfile | null;
  profileBlock?: string;
  canonText: string;
  chapters: Array<{ chapterIndex: number; title: string; content: string }>;
}): string {
  const excerpts = args.chapters.slice(0, 5).map((chapter) => (
    `【第${chapter.chapterIndex}章 ${chapter.title}】\n${chapter.content.slice(0, 4000)}`
  )).join('\n\n');
  return [
    `你是网文平台资深编辑，正在评估《${args.bookTitle}》（${args.genre}）前 ${Math.min(5, args.chapters.length)} 章是否具备投稿竞争力。`,
    '只评估商业质量，不做逐字校对，不预测具体签约率；评分必须基于文本证据。',
    ...(args.profileBlock ? [args.profileBlock] : []),
    `【设定卡】${args.canonText.slice(0, 4000)}`,
    excerpts,
    `评分维度与权重：${COMMERCIAL_DIMENSIONS.map((item) => `${item.label} ${item.id} ${item.weight}%`).join('；')}。score 必须是按此权重的加权总分（0–100）。`,
    `严格只输出 JSON：{"score":0-100,"summary":"一句话总评","scores":{${COMMERCIAL_DIMENSIONS.map((item) => `"${item.id}":0-100`).join(',')}},"issues":[{"dimension":"${COMMERCIAL_DIMENSIONS.map((item) => item.id).join('|')}","severity":"P0|P1|P2","problem":"具体问题","suggestion":"具体改法"}]}。最多 10 条问题。`,
  ].join('\n\n');
}

export function parseCommercialReview(raw: string): CommercialReviewResult | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof obj.score !== 'number' || !Number.isFinite(obj.score)) return null;
    const clamp = (value: unknown, fallback = 0): number => (
      typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : fallback
    );
    if (!obj.scores || typeof obj.scores !== 'object' || Array.isArray(obj.scores)) return null;
    const rawScores = obj.scores as Record<string, unknown>;
    const scores: Record<string, number> = {};
    for (const dim of COMMERCIAL_DIMENSIONS) {
      // 缺维度不再默认 60 分：模型漏填就是无效输出，拒绝而不是伪造一个及格的分数
      if (typeof rawScores[dim.id] !== 'number' || !Number.isFinite(rawScores[dim.id] as number)) return null;
      scores[dim.id] = clamp(rawScores[dim.id]);
    }
    const issues: CommercialIssue[] = Array.isArray(obj.issues)
      ? obj.issues.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object').slice(0, 10).map((item) => ({
        dimension: typeof item.dimension === 'string' ? item.dimension.slice(0, 40) : 'narrative_quality',
        severity: (item.severity === 'P0' || item.severity === 'P1' ? item.severity : 'P2') as CommercialIssue['severity'],
        problem: typeof item.problem === 'string' ? item.problem.slice(0, 300) : '',
        suggestion: typeof item.suggestion === 'string' ? item.suggestion.slice(0, 300) : '',
      })).filter((item) => item.problem)
      : [];
    // 总分由代码按 rubric 权重计算，不信任模型自己报的 score
    const weighted = COMMERCIAL_DIMENSIONS.reduce((sum, dim) => sum + scores[dim.id] * dim.weight, 0) / 100;
    const score = clamp(weighted);
    return {
      score,
      summary: typeof obj.summary === 'string' ? obj.summary.slice(0, 300) : '',
      scores,
      issues,
    };
  } catch {
    return null;
  }
}
