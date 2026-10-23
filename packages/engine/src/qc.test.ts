import { describe, expect, it } from 'vitest';
import { buildQcBlock, countOutsideQuotes, countWords, runQc } from './qc';

const SENTENCE = '陈默把书塞回包里，转身看向走廊尽头。';
const baseline = SENTENCE.repeat(110); // 约 1980 字，无违禁词

describe('countWords', () => {
  it('去除所有空白后计数', () => {
    expect(countWords('一二三\n四五 六')).toBe(6);
  });
});

describe('countOutsideQuotes', () => {
  it('引号内的第一人称不计入', () => {
    expect(countOutsideQuotes('他说：“我没拿。”')).toBe(0);
  });
  it('引号外第一人称计入', () => {
    expect(countOutsideQuotes('我看着他：“你走吧。”')).toBe(1);
  });
  it('支持「」引号', () => {
    expect(countOutsideQuotes('「我走了」他说。')).toBe(0);
  });
});

describe('runQc', () => {
  it('干净的 2000 字正文通过', () => {
    const report = runQc(baseline);
    expect(report.hard).toBe(false);
    expect(report.issues).toEqual([]);
    expect(report.wordCount).toBeGreaterThan(1800);
  });

  it('字数不足判硬伤', () => {
    const report = runQc('太短了。');
    expect(report.hard).toBe(true);
    expect(report.issues.join()).toContain('字数不足');
  });

  it('AI 套话超过 3 次判硬伤，并保留真实词频', () => {
    const report = runQc(`${baseline}仿佛仿佛仿佛仿佛`);
    expect(report.aiCount).toBe(4);
    expect(report.hard).toBe(true);
    expect(report.issues.join()).toContain('AI词超标');
  });

  it('单个词滥用也能被抓到（旧实现会把词频截断到 3 而漏判）', () => {
    const text = `${baseline}${'仿佛'.repeat(20)}`;
    const report = runQc(text);
    expect(report.aiCount).toBe(20);
    expect(report.hard).toBe(true);
  });

  it('禁意象出现一次即硬伤', () => {
    const report = runQc(`${baseline}路灯下。`);
    expect(report.imageCount).toBe(1);
    expect(report.hard).toBe(true);
  });

  it('引号外第一人称判硬伤', () => {
    const report = runQc(`${baseline}我知道。`);
    expect(report.outsideQuoteCount).toBe(1);
    expect(report.hard).toBe(true);
  });
});

describe('buildQcBlock', () => {
  it('为每类问题生成可执行指令', () => {
    const block = buildQcBlock(runQc(`${baseline}仿佛路灯我`));
    expect(block).toContain('AI套话清零');
    expect(block).toContain('禁意象清零');
    expect(block).toContain('引号外我清零');
  });
});
