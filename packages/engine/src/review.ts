import { beatPromptBlock, type ChapterBeat } from './beat';
import { DIMENSION_PASS_SCORE, REVIEW_DIMENSIONS, WORDY_P0_MARKERS } from './constants';
import type {
  GenerationVerdict,
  QcReport,
  ReviewIssue,
  ReviewPromptInput,
  ReviewReport,
} from './types';
import { parseGenreReview, type GenreReviewRubric } from './genre-review';

/** 从模型输出中截取第一个 JSON 对象；解析失败返回 null，由调用方保守判重写。 */
export function parseReview(raw: string, rubric?: GenreReviewRubric): ReviewReport | null {
  if (!raw) return null;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as ReviewReport & { genre_review?: unknown; genreReview?: unknown };
    if (!obj || typeof obj !== 'object' || !obj.verdict) return null;
    const genreReview = parseGenreReview(obj.genreReview ?? obj.genre_review, rubric);
    return genreReview ? { ...obj, genreReview } : obj;
  } catch {
    return null;
  }
}

export function issueCount(report: ReviewReport | null, severity: string): number {
  return (report?.issues ?? []).filter((issue) => issue.severity === severity).length;
}

function isWordyIssue(issue: ReviewIssue): boolean {
  const text = `${issue.problem ?? ''}${issue.location ?? ''}`;
  return WORDY_P0_MARKERS.some((marker) => text.includes(marker));
}

/**
 * 叙事类 P0：设定矛盾/逻辑硬伤/信息链断裂/重演前章/未完成任务/虚构结算/系统泄露。
 * 用词类 P0 不计入，避免审核模型自扩词表造成误杀。
 */
export function p0NarrativeCount(report: ReviewReport | null): number {
  return (report?.issues ?? []).filter(
    (issue) => issue.severity === 'P0' && !isWordyIssue(issue),
  ).length;
}

export function lowDimensions(report: ReviewReport | null): string[] {
  const dims = report?.dimensions ?? {};
  const low: string[] = [];
  for (const key of REVIEW_DIMENSIONS) {
    const value = Number(dims[key]);
    if (!(value >= DIMENSION_PASS_SCORE)) {
      low.push(`${key}=${dims[key] == null ? '无分' : dims[key]}`);
    }
  }
  return low;
}

/**
 * 最终判定：QC 无硬伤 且 无叙事类 P0 才通过。
 * P1/P2 与维度分只记录不阻断（旧流水线 novel-volume-prod.js:584-586），
 * 因为"能改的问题"应该交给工作台，而不是让模型无限自我否决。
 */
export function decide(report: ReviewReport | null, qc: QcReport): GenerationVerdict {
  const p0Narrative = p0NarrativeCount(report);
  const p1 = issueCount(report, 'P1');
  const low = lowDimensions(report);
  const reasons: string[] = [];

  if (qc.issues.length) reasons.push(...qc.issues.map((issue) => `QC：${issue}`));
  if (p0Narrative > 0) reasons.push(`叙事类 P0 ×${p0Narrative}`);
  if (!report) reasons.push('审稿输出不可解析，保守判重写');

  return {
    pass: !qc.hard && p0Narrative === 0 && Boolean(report),
    p0Narrative,
    p0Raw: issueCount(report, 'P0'),
    p1,
    lowDimensions: low,
    reasons,
  };
}

/** 审稿提示词：注入正文 + 任务分工 + 前章事件 + 细纲 + canon + cast + 前文 + 红线 + 审稿口径。 */
export function buildReviewPrompt(input: ReviewPromptInput): string {
  return [
    input.roleText,
    '# 用户提交的小说内容',
    `【本章正文】（${input.wordCount}字）\n${input.content}`,
    `【本章任务分工（卷蓝图指定。若正文未推进该事件或写成其他章任务 → P0）】${input.chapterTask || '（未细分）'}`,
    `【本卷主题】${input.volumeTheme || ''}`,
    `【本卷前章已发生事件（重演或换皮复述 → P0）】${input.volDoneEvents || '（无）'}`,
    `【本章细纲】${input.outlineText}`,
    `【本章相关设定】${input.canonText}`,
    `【本章出场人物档案】${input.castText}`,
    // 人物当前状态：让审稿能判"人物说出了他此刻还不该知道的信息"（信息链断裂）。
    // filter(Boolean) 兜住空段，缺失时输出与改造前逐字一致。
    input.characterStatesText
      ? `【人物当前状态（判断"人物说出了他此刻还不该知道的信息"→ P0 信息链断裂）】${input.characterStatesText}`
      : '',
    `【前文摘要（最近3章）】${input.prevSummaries}`,
    `【红线要求】${input.redlineText}`,
    input.beat ? beatPromptBlock(input.beat) : '',
    input.recentEndings?.length
      ? `【最近章节结尾（检查是否同型/同意象/同位置）】\n${input.recentEndings.map((item, index) => `最近${index + 1}章尾：${item}`).join('\n')}`
      : '',
    input.volumeHandoff ? `【上一卷交接（第一章必须承接）】${input.volumeHandoff}` : '',
    input.beat || input.endingGuidance
      ? `【本章结尾判定】不要因为章末没有强悬念或疑问句而判 P0；只有本章任务未完成、为吊胃口强行新增人物/冲突导致小情节未闭环，才按叙事问题记录。\n${input.endingGuidance ? `【本章结尾口径】${input.endingGuidance}` : ''}`
      : '',
    input.beat
      ? '【结尾验收】核对本章关系变化是否真的发生、结尾是否符合节拍中的方式与落点、无钩子章是否用疑问/短信/新人物硬造悬念、有钩子章是否只有一个钩子且绑定本章变化。'
      : '',
    input.writingProfileBlock ?? '',
    input.genreReviewBlock ?? '',
    input.structText,
  ].filter(Boolean).join('\n\n');
}

/** 重写提示词：只改被指出的问题，不偏离细纲与红线，不改剧情骨架。 */
export function buildRewritePrompt(args: {
  chapterIndex: number;
  previousText: string;
  qcBlock: string;
  p0Block: string;
  reviewIssues: string;
  outlineText: string;
  redlineText: string;
  targetWords: { min: number; max: number };
  endingGuidance?: string;
  beat?: ChapterBeat | null;
  recentEndings?: string[];
  volumeHandoff?: string;
  writingProfileBlock?: string;
}): string {
  const { chapterIndex, previousText, qcBlock, p0Block, reviewIssues, outlineText, redlineText, targetWords, endingGuidance, beat, recentEndings, volumeHandoff } = args;
  return [
    `你是签约级网文作者。下面是第${chapterIndex}章的上一版正文与审稿意见，请按意见逐条修订（只改被指出的问题，不偏离细纲与红线，不改变剧情骨架），重新输出完整正文（${targetWords.min}-${targetWords.max}字）。`,
    qcBlock,
    p0Block,
    `【审稿意见】${reviewIssues}`,
    args.writingProfileBlock ?? '',
    beat ? beatPromptBlock(beat) : '',
    endingGuidance ? `【本章结尾口径】${endingGuidance}` : '',
    recentEndings?.length
      ? `【最近章节结尾（不得复用其句式/意象/道具；禁止连续复写 40 字以上原文或整段收尾）】\n${recentEndings.map((item, index) => `最近${index + 1}章尾：${item}`).join('\n')}`
      : '',
    volumeHandoff ? `【上一卷交接（第一章必须承接）】${volumeHandoff}` : '',
    `【上一版正文】\n${previousText}`,
    `【细纲】${outlineText}`,
    `【红线】${redlineText}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 把审稿问题渲染成重写提示词可读的清单。 */
export function formatIssues(report: ReviewReport | null, qc: QcReport): string {
  const lines: string[] = [];
  for (const issue of report?.issues ?? []) {
    lines.push(`[${issue.severity}] ${issue.location ?? ''}：${issue.problem ?? ''}（建议：${issue.suggestion ?? ''}）`);
  }
  for (const issue of qc.issues) lines.push(`[QC] ${issue}`);
  return lines.join('\n');
}

/** 拆分"标题 + 摘要"输出：首行标题，其余为摘要。解析失败时退化为默认标题。 */
export function parseSummary(raw: string, fallbackTitle: string): { title: string; summary: string } {
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return { title: fallbackTitle, summary: raw.trim() };
  const title = lines[0].replace(/^第\d+章\s*/, '').replace(/[《》"“”]/g, '').slice(0, 20) || fallbackTitle;
  return { title, summary: lines.slice(1).join('\n').trim() };
}

/** 叙事类 P0 的强指令块。 */
export function buildP0Block(report: ReviewReport | null): string {
  return (report?.issues ?? [])
    .filter((issue) => issue.severity === 'P0' && !isWordyIssue(issue))
    .map((issue) => `【P0 必须消除】${issue.location ?? ''}：${issue.problem ?? ''}（改法：${issue.suggestion ?? ''}）`)
    .join('\n');
}
