/** 生成与审稿链路共享的类型定义。字段语义对齐旧流水线 novel-volume-prod.js:612-617。 */
import type { ChapterBeat } from './beat';
import type { PovId } from './profiles/types';
import type { GenreProfile } from './genre-profile';

export type Severity = 'P0' | 'P1' | 'P2';

export interface ReviewIssue {
  severity: Severity;
  location?: string;
  problem?: string;
  suggestion?: string;
}

export interface GenreReviewDimensionResult {
  key: string;
  /** 0–5 分 */
  score: number;
  weight: number;
  reason: string;
}

export interface GenreReviewIssueResult {
  category: string;
  severity: Severity;
  description: string;
  suggestion: string;
}

export interface GenreReviewResult {
  genreMatchScore: number;
  styleConsistencyScore: number;
  narrativeScore: number;
  readerEngagementScore: number;
  dimensions: GenreReviewDimensionResult[];
  genreIssues: GenreReviewIssueResult[];
}

export interface ReviewReport {
  verdict?: string;
  dimensions?: Record<string, number | string>;
  issues?: ReviewIssue[];
  overall?: string;
  /** 题材专项审稿（V1.1）；旧报告/旧路径为空，仅记录不参与自动判定 */
  genreReview?: GenreReviewResult | null;
}

export type QcDetailType = 'AI词' | '禁意象' | '引号外我';

export interface QcDetail {
  type: QcDetailType;
  word: string;
  count: number;
  samples: string[];
}

export interface QcReport {
  wordCount: number;
  issues: string[];
  hard: boolean;
  details: QcDetail[];
  aiCount: number;
  imageCount: number;
  outsideQuoteCount: number;
  /** 本次 QC 是否按第一人称画像放宽了「引号外我」硬门（报告即所用量表的记录） */
  allowFirstPerson?: boolean;
}

/** 单章生成所需的全部上下文，对应旧流水线 组装-材料 节点（:384-408）。 */
export interface ChapterPromptInput {
  bookTitle: string;
  chapterIndex: number;
  chapterTitle?: string;
  /** 题材/主题：用于注入题材边界（现实向不出现系统/金手指） */
  genre?: string;
  topic?: string;
  /** 已按 Writing Profile 计算过的题材画像；不传时按 genre/topic 走 legacy 判定 */
  genreProfile?: GenreProfile;
  /** 叙事视角（来自写作画像）。不传时提示词沿用旧文案「第三人称有限视角」，保证 legacy 逐字不变 */
  pov?: PovId;
  /** 卷蓝图里本章的任务分工 */
  chapterTask?: string;
  volumeTheme?: string;
  canonText: string;
  castText: string;
  prevSummaries: string;
  outlineText: string;
  redlineText: string;
  targetWords: { min: number; max: number };
  /** 系统流/金手指账本等硬性口径，可从 canon 派生 */
  ledgerText?: string;
  /** 本章结尾口径：普通章自然收束、关键节点才允许轻伏笔 */
  endingGuidance?: string;
  /** 结构化章节节拍；有值时优先于 endingGuidance */
  beat?: ChapterBeat | null;
  /** 最近 3 章正文结尾片段，用于避免同型重复 */
  recentEndings?: string[];
  /** 上一卷交接包（仅每卷第一章注入） */
  volumeHandoff?: string;
  /** 平台风格块（番茄/七猫/起点） */
  platformBlock?: string;
  /** 文风预设块（见 style.ts）；不传则用 DEFAULT_STYLE_BLOCK */
  styleBlock?: string;
  /** 已完成卷的卷级概要（跨卷长程记忆）；不传或为空时不注入该段 */
  volumeSummaries?: string;
  /** 人物当前状态（只列与初始设定的差异）；不传或为空时不注入该段 */
  characterStates?: string;
  /** Writing Profile Engine 组装出的创作画像块；旧路径不传时提示词逐字不变 */
  writingProfileBlock?: string;
}

export interface ReviewPromptInput {
  chapterIndex: number;
  chapterTitle?: string;
  content: string;
  wordCount: number;
  chapterTask?: string;
  volumeTheme?: string;
  volDoneEvents?: string;
  outlineText: string;
  canonText: string;
  castText: string;
  prevSummaries: string;
  redlineText: string;
  roleText: string;
  structText: string;
  /** 本章结尾口径：审稿不要反向要求强悬念 */
  endingGuidance?: string;
  /** 结构化章节节拍 */
  beat?: ChapterBeat | null;
  /** 最近 3 章正文结尾片段 */
  recentEndings?: string[];
  /** 上一卷交接包（每卷第一章） */
  volumeHandoff?: string;
  /** 人物当前状态；审稿据此判"信息链断裂"。不传或为空时不注入该段 */
  characterStatesText?: string;
  /** Writing Profile Engine 组装出的创作画像块；旧路径不传时提示词逐字不变 */
  writingProfileBlock?: string;
  /** 题材专项审稿 Rubric 块（V1.1）；旧路径不传时提示词逐字不变 */
  genreReviewBlock?: string;
}

export interface GenerationVerdict {
  pass: boolean;
  p0Narrative: number;
  p0Raw: number;
  p1: number;
  lowDimensions: string[];
  reasons: string[];
}

export interface ChapterOutline {
  chapter_index: number;
  chapter_title: string;
  core_event: string;
  hook: string;
  cast_ids?: string[];
}
