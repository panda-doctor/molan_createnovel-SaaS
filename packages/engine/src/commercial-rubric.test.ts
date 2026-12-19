import { describe, expect, it } from 'vitest';
import { COMMERCIAL_DIMENSIONS, parseCommercialReview } from './index';

const all = (value: number) => Object.fromEntries(COMMERCIAL_DIMENSIONS.map((dim) => [dim.id, value]));

describe('商业评价解析', () => {
  it('空对象 / 缺维度 / 非数字都返回 null（不再默认 60 分）', () => {
    expect(parseCommercialReview('{}')).toBeNull();
    expect(parseCommercialReview(JSON.stringify({ score: 80, scores: { market_position: 80 } }))).toBeNull();
    expect(parseCommercialReview(JSON.stringify({
      score: 80, scores: { ...all(80), opening_appeal: '高' },
    }))).toBeNull();
  });

  it('总分按 rubric 权重重算，不信任模型自报的 score', () => {
    const scores = { ...all(50), opening_appeal: 100 }; // opening_appeal 权重 20%
    const parsed = parseCommercialReview(JSON.stringify({ score: 1, summary: 'ok', scores, issues: [] }));
    expect(parsed).not.toBeNull();
    expect(parsed!.score).toBe(60); // 50 + 20% × (100 − 50) = 60
    expect(parsed!.scores.opening_appeal).toBe(100);
  });
});
