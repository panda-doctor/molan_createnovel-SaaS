import { describe, expect, it } from 'vitest';
import { decide, parseReview, p0NarrativeCount } from './review';
import { runQc } from './qc';
import type { ReviewReport } from './types';

const cleanQc = runQc('陈默把书塞回包里，转身看向走廊尽头。'.repeat(110));

const report = (partial: Partial<ReviewReport>): ReviewReport => ({
  verdict: 'rewrite',
  dimensions: { 文笔: 8, 代入感: 8, 开篇: 8, 节奏: 8, 连贯性: 8, AI痕迹: 8, 场景冗余: 8 },
  issues: [],
  ...partial,
});

describe('parseReview', () => {
  it('能从带前后缀的输出中截取 JSON', () => {
    const parsed = parseReview('这是审稿结果：\n```json\n{"verdict":"pass","issues":[]}\n```\n以上。');
    expect(parsed?.verdict).toBe('pass');
  });

  it('无 verdict 视为解析失败', () => {
    expect(parseReview('{"issues":[]}')).toBeNull();
  });

  it('非 JSON 返回 null', () => {
    expect(parseReview('整体不错，建议加强开篇。')).toBeNull();
  });
});

describe('p0NarrativeCount', () => {
  it('用词类 P0 不计入叙事类', () => {
    const p0 = p0NarrativeCount(
      report({ issues: [{ severity: 'P0', problem: '出现禁意象"路灯"' }, { severity: 'P0', problem: 'AI套话超标' }] }),
    );
    expect(p0).toBe(0);
  });

  it('设定矛盾属于叙事类 P0', () => {
    const p0 = p0NarrativeCount(report({ issues: [{ severity: 'P0', problem: '与 canon 设定矛盾：主角突然会飞' }] }));
    expect(p0).toBe(1);
  });
});

describe('decide', () => {
  it('QC 干净且无叙事 P0 → 通过，P1 只记录', () => {
    const verdict = decide(report({ issues: [{ severity: 'P1', problem: '对话可再紧凑' }] }), cleanQc);
    expect(verdict.pass).toBe(true);
    expect(verdict.p1).toBe(1);
  });

  it('叙事 P0 存在 → 重写', () => {
    const verdict = decide(report({ issues: [{ severity: 'P0', problem: '重演了上一章的危机' }] }), cleanQc);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join()).toContain('叙事类 P0');
  });

  it('QC 硬伤存在 → 重写', () => {
    const dirty = runQc('太短。');
    const verdict = decide(report({}), dirty);
    expect(verdict.pass).toBe(false);
  });

  it('审稿不可解析 → 保守判重写', () => {
    const verdict = decide(null, cleanQc);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join()).toContain('不可解析');
  });

  it('维度低分不阻断通过', () => {
    const low = report({ dimensions: { 文笔: 5, 代入感: 4 } });
    const verdict = decide(low, cleanQc);
    expect(verdict.pass).toBe(true);
    expect(verdict.lowDimensions.length).toBeGreaterThan(0);
  });
});
