import { WORD_COUNT_MAX, WORD_COUNT_MIN } from '@novel/engine';

/**
 * 单章目标字数（R5）。
 *
 * 旧实现：`±10% × clamp(书级字数, 1800, 2600)`。它与 QC 硬门 1800–2800 不重叠：
 * 1800 字书的目标是 1620–1980，模型严格按目标写也可能被判「字数不足」，
 * 白白消耗一轮重写；2600 字书的目标上限 2860 同样越过硬门。
 *
 * 现在把目标区间与硬门求交：模型按目标写，一定落在 QC 可接受区间内。
 */
export function chapterTargetWords(wordsPerChapter: number): { min: number; max: number } {
  const raw = Number.isFinite(wordsPerChapter) ? wordsPerChapter : 2000;
  const base = Math.min(Math.max(raw, 1800), 2600);
  return {
    min: Math.max(WORD_COUNT_MIN, Math.round(base * 0.9)),
    max: Math.min(WORD_COUNT_MAX, Math.round(base * 1.1)),
  };
}
