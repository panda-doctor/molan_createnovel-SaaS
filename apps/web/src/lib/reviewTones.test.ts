import { describe, expect, it } from 'vitest';
import { DEFAULT_REVIEW_TONE, REVIEW_TONE_OPTIONS, reviewToneLabel } from './reviewTones';

describe('审稿尺度（前端）', () => {
  it('id 与 engine 的 REVIEW_TONES 一致，默认项在首位', () => {
    expect(REVIEW_TONE_OPTIONS.map((tone) => tone.id)).toEqual(['standard', 'strict', 'lenient']);
    expect(REVIEW_TONE_OPTIONS[0].id).toBe(DEFAULT_REVIEW_TONE);
  });

  it('每项都有可读的名称与说明', () => {
    for (const tone of REVIEW_TONE_OPTIONS) {
      expect(tone.label.length).toBeGreaterThan(0);
      expect(tone.hint.length).toBeGreaterThan(6);
    }
  });

  it('未知 id 回落到默认名称，不显示空白', () => {
    expect(reviewToneLabel('nope')).toBe(REVIEW_TONE_OPTIONS[0].label);
    expect(reviewToneLabel(null)).toBe('标准');
    expect(reviewToneLabel('strict')).toBe('严格');
  });
});