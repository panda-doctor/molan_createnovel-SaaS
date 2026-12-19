/**
 * Genre Review：题材专项审稿评分（V1.1）。
 *
 * 设计：
 *   - 通用 QC + 原有 P0 判定保持原规则；
 *   - 题材评分是“软指标”，第一阶段只记录、不直接触发额外重写；
 *   - 维度采用 0–5 分，权重按题材配置并由代码归一化；
 *   - 旧路径不传 genreReviewBlock 时，审稿提示词与输出逐字不变。
 */
import type { GenreReviewIssueResult, GenreReviewResult, GenreReviewDimensionResult } from './types';
import type { WritingProfile } from './writing-profile';

export interface GenreReviewRubricDimension {
  key: string;
  label: string;
  weight: number;
  description: string;
}

export interface GenreReviewRubric {
  primary: string;
  label: string;
  dimensions: GenreReviewRubricDimension[];
}

export const GENRE_REVIEW_RUBRIC_VERSION = 'v1';

const BASE_DIMENSIONS: Record<string, { label: string; description: string }> = {
  genre_fit: { label: '题材匹配', description: '是否符合题材/细分题材的读者期待与核心冲突' },
  characters: { label: '人物塑造', description: '人物动机、行为一致性与辨识度' },
  logic: { label: '逻辑合理', description: '因果、设定与情节推进是否自洽' },
  emotion: { label: '情绪表现', description: '情绪是否通过行为/对话/细节成立' },
  clues: { label: '线索布局', description: '线索/伏笔是否有来源、有回收' },
  worldview: { label: '世界观', description: '世界规则与设定是否稳定、有边界' },
  growth: { label: '成长推进', description: '目标、行动、阻碍与成长反馈是否成立' },
  relationship: { label: '关系推进', description: '人物关系是否有可感知的变化' },
};

const WEIGHTS: Record<string, Record<string, number>> = {
  romance: { genre_fit: 20, characters: 15, logic: 10, emotion: 20, clues: 5, worldview: 5, growth: 10, relationship: 15 },
  mystery: { genre_fit: 20, characters: 10, logic: 25, emotion: 5, clues: 25, worldview: 5, growth: 0, relationship: 10 },
  fantasy: { genre_fit: 15, characters: 10, logic: 15, emotion: 5, clues: 10, worldview: 20, growth: 20, relationship: 5 },
  urban: { genre_fit: 20, characters: 15, logic: 20, emotion: 10, clues: 5, worldview: 5, growth: 15, relationship: 10 },
  ancient_romance: { genre_fit: 20, characters: 15, logic: 10, emotion: 20, clues: 5, worldview: 10, growth: 5, relationship: 15 },
  sci_fi: { genre_fit: 15, characters: 10, logic: 20, emotion: 5, clues: 10, worldview: 25, growth: 10, relationship: 5 },
  historical: { genre_fit: 20, characters: 10, logic: 20, emotion: 5, clues: 10, worldview: 20, growth: 10, relationship: 5 },
  real_life: { genre_fit: 20, characters: 20, logic: 15, emotion: 15, clues: 0, worldview: 5, growth: 15, relationship: 10 },
  game: { genre_fit: 15, characters: 10, logic: 20, emotion: 5, clues: 5, worldview: 15, growth: 20, relationship: 10 },
  system: { genre_fit: 15, characters: 10, logic: 20, emotion: 5, clues: 5, worldview: 20, growth: 20, relationship: 5 },
};

function normalizeWeights(raw: Record<string, number>): Record<string, number> {
  const entries = Object.entries(raw).filter(([, value]) => value > 0);
  const total = entries.reduce((sum, [, value]) => sum + value, 0);
  if (!total) return raw;
  return Object.fromEntries(entries.map(([key, value]) => [key, Math.round((value / total) * 100)]));
}

export function genreReviewRubricFor(profile: WritingProfile): GenreReviewRubric {
  const primary = profile.genre.primary;
  const raw = WEIGHTS[primary] ?? WEIGHTS.urban;
  const weights = normalizeWeights(raw);
  const dimensions = Object.entries(weights).map(([key, weight]) => ({
    key,
    label: BASE_DIMENSIONS[key]?.label ?? key,
    weight,
    description: BASE_DIMENSIONS[key]?.description ?? '',
  }));
  return { primary, label: profile.market.targetAudience || primary, dimensions };
}

/** 注入审稿提示词的题材专项要求；仅带画像的新审稿路径使用。 */
export function buildGenreReviewBlock(profile: WritingProfile): string {
  const rubric = genreReviewRubricFor(profile);
  const dims = rubric.dimensions.map((dim) => `- ${dim.key}（${dim.label}，权重 ${dim.weight}）：${dim.description}`).join('\n');
  return [
    '【题材专项审稿（软指标，不改变通用 P0 判定）】',
    `题材：${profile.genre.primary}/${profile.genre.subgenre}；请按以下维度给出 0–5 分并说明理由：`,
    dims,
    '在原有 JSON 输出中额外增加字段：',
    '{"genre_review":{"genreMatchScore":0-100,"styleConsistencyScore":0-100,"narrativeScore":0-100,"readerEngagementScore":0-100,"dimensions":[{"key":"上方维度 key","score":0-5,"weight":权重,"reason":"具体依据"}],"genreIssues":[{"category":"维度 key","severity":"P0|P1|P2","description":"具体问题","suggestion":"具体改法"}]}}',
    '注意：题材低分只记录并提醒人工审稿，不要因此否定通用 P0 判定；问题必须指向正文证据。',
  ].join('\n');
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function parseDimensions(raw: unknown): GenreReviewDimensionResult[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object').slice(0, 12).map((item) => ({
    key: typeof item.key === 'string' ? item.key.slice(0, 40) : 'unknown',
    score: clamp(item.score, 0, 5, 0),
    weight: clamp(item.weight, 0, 100, 0),
    reason: typeof item.reason === 'string' ? item.reason.slice(0, 300) : '',
  }));
}

function parseIssues(raw: unknown): GenreReviewIssueResult[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object').slice(0, 10).map((item) => ({
    category: typeof item.category === 'string' ? item.category.slice(0, 40) : 'genre_fit',
    severity: (item.severity === 'P0' || item.severity === 'P1' ? item.severity : 'P2') as GenreReviewIssueResult['severity'],
    description: typeof item.description === 'string' ? item.description.slice(0, 300) : '',
    suggestion: typeof item.suggestion === 'string' ? item.suggestion.slice(0, 300) : '',
  })).filter((item) => item.description);
}

/** 解析模型输出中的 genre_review；字段缺失/格式错误返回 null，不影响旧审稿报告。
 *  传入 rubric 时用**代码里的权重**覆盖模型回传的 weight（模型不该决定自己的评分权重）。 */
export function parseGenreReview(raw: unknown, rubric?: GenreReviewRubric): GenreReviewResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const hasKnown = ['genreMatchScore', 'styleConsistencyScore', 'narrativeScore', 'readerEngagementScore', 'dimensions', 'genreIssues']
    .some((key) => key in record);
  if (!hasKnown) return null;
  const dimensions = parseDimensions(record.dimensions);
  const result: GenreReviewResult = {
    genreMatchScore: clamp(record.genreMatchScore, 0, 100, 0),
    styleConsistencyScore: clamp(record.styleConsistencyScore, 0, 100, 0),
    narrativeScore: clamp(record.narrativeScore, 0, 100, 0),
    readerEngagementScore: clamp(record.readerEngagementScore, 0, 100, 0),
    dimensions,
    genreIssues: parseIssues(record.genreIssues),
  };
  if (!rubric) return result;
  const weights = new Map(rubric.dimensions.map((item) => [item.key, item.weight]));
  return { ...result, dimensions: dimensions.map((item) => ({ ...item, weight: weights.get(item.key) ?? 0 })) };
}

/** 加权总分（0–100），供 UI/评测展示；不参与自动判定。 */
export function genreReviewWeightedScore(result: GenreReviewResult): number | null {
  const scored = result.dimensions.filter((item) => item.weight > 0);
  if (!scored.length) return null;
  const totalWeight = scored.reduce((sum, item) => sum + item.weight, 0);
  const weighted = scored.reduce((sum, item) => sum + (item.score / 5) * 100 * item.weight, 0);
  return totalWeight ? Math.round(weighted / totalWeight) : null;
}
