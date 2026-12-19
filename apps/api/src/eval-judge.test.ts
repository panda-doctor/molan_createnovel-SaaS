import { describe, expect, it } from 'vitest';
import { parseBlindJudge } from './eval-judge';

const side = { styleConsistency: 80, genreFit: 80, naturalness: 80, engagement: 80 };

describe('盲评裁判解析', () => {
  it('空对象 / winner 非法 / 缺维度 / 缺 confidence → null', () => {
    expect(parseBlindJudge('{}')).toBeNull();
    expect(parseBlindJudge('{"winner":"A"}')).toBeNull();
    expect(parseBlindJudge(JSON.stringify({ winner: 'X', confidence: 80, scores: { X: side }, rationale: 'x' }))).toBeNull();
    expect(parseBlindJudge(JSON.stringify({
      winner: 'X', scores: { X: side, Y: side }, rationale: 'x',
    }))).toBeNull();
    expect(parseBlindJudge(JSON.stringify({
      winner: 'X', confidence: 80, scores: { X: side, Y: { ...side, genreFit: '高' } }, rationale: 'x',
    }))).toBeNull();
  });

  it('合法输出正常返回（含 tie）', () => {
    const parsed = parseBlindJudge(JSON.stringify({
      winner: 'tie', confidence: 55, scores: { X: side, Y: side }, rationale: '差异不足',
    }));
    expect(parsed?.winner).toBe('tie');
    expect(parsed?.scores.X.engagement).toBe(80);
  });
});
