import { describe, expect, it } from 'vitest';
import { aggregateMetrics, analyzeProse } from './metrics';

const sample = [
  '陈默推开门，走廊里没有人，只有窗外的雨声。',
  '“你终于来了。”温柚抬起头，眼睛有些红。',
  '他没有说话，把伞靠在墙边，水滴顺着伞骨落在地上。',
].join('\n');

describe('analyzeProse', () => {
  it('统计段数、句长与对话行占比', () => {
    const metrics = analyzeProse(sample);
    expect(metrics.paragraphCount).toBe(3);
    expect(metrics.dialogueRatio).toBeCloseTo(33.3, 1);
    expect(metrics.avgSentenceLength).toBeGreaterThan(0);
    expect(metrics.wordCount).toBeGreaterThan(40);
  });

  it('开篇出现引号或冲突词判定为有钩子', () => {
    expect(analyzeProse(sample).openingHook).toBe(true);
    expect(analyzeProse('晨光透过窗帘，落在木地板上。'.repeat(10)).openingHook).toBe(false);
  });

  it('章末以问号/省略号/引号收束判定为有钩子', () => {
    expect(analyzeProse('他抬起头，问：“谁在外面？”').endingHook).toBe(true);
  });

  it('统计 AI 口径词频（按千字归一）', () => {
    const metrics = analyzeProse('仿佛'.repeat(10) + sample);
    expect(metrics.aiHits).toBeGreaterThanOrEqual(10);
    expect(metrics.aiHitsPerThousand).toBeGreaterThan(0);
  });
});

describe('aggregateMetrics', () => {
  it('聚合多章均值与钩子命中率', () => {
    const a = analyzeProse(sample);
    const b = analyzeProse('晨光透过窗帘，落在木地板上。'.repeat(10));
    const summary = aggregateMetrics([a, b]);
    expect(summary.chapters).toBe(2);
    expect(summary.openingHookRate).toBe(50);
    expect(summary.avgWordCount).toBeGreaterThan(0);
  });
});
