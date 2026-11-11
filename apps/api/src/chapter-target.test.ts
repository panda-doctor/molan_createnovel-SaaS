import { describe, expect, it } from 'vitest';
import { WORD_COUNT_MAX, WORD_COUNT_MIN } from '@novel/engine';
import { chapterTargetWords } from './chapter-target';

/**
 * R5 回归：目标字数必须落在 QC 硬门 1800–2800 内。
 * 旧口径下 1800 字书的目标是 1620–1980，模型照做也会被判「字数不足」。
 */
describe('单章目标字数与 QC 硬门求交', () => {
  it('1800 字书：下限被硬门抬到 1800', () => {
    expect(chapterTargetWords(1800)).toEqual({ min: 1800, max: 1980 });
  });

  it('2000 字书：目标区间完全落在硬门内', () => {
    expect(chapterTargetWords(2000)).toEqual({ min: 1800, max: 2200 });
  });

  it('2600 字书：上限被硬门压到 2800', () => {
    expect(chapterTargetWords(2600)).toEqual({ min: 2340, max: 2800 });
  });

  it('书级字数越界时按 1800–2600 边界处理', () => {
    expect(chapterTargetWords(1000)).toEqual(chapterTargetWords(1800));
    expect(chapterTargetWords(4000)).toEqual(chapterTargetWords(2600));
  });

  it('任意书级字数下，目标区间都在 QC 硬门内', () => {
    for (const words of [0, 1200, 1800, 2000, 2200, 2600, 3000, 99999, Number.NaN]) {
      const target = chapterTargetWords(words);
      expect(target.min).toBeGreaterThanOrEqual(WORD_COUNT_MIN);
      expect(target.max).toBeLessThanOrEqual(WORD_COUNT_MAX);
      expect(target.min).toBeLessThan(target.max);
    }
  });
});
