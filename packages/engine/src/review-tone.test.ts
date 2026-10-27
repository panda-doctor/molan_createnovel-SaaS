import { describe, expect, it } from 'vitest';
import { DEFAULT_REVIEW_ROLE, DEFAULT_REVIEW_STRUCT } from './constants';
import { DEFAULT_REVIEW_TONE_ID, REVIEW_TONES, reviewTone, reviewToneIds } from './review-tone';

/**
 * 审稿尺度的安全边界：
 *   - standard 必须**逐字等于**既有常量（不选尺度的书行为完全不变）；
 *   - 每套尺度都要自带输出结构（否则审稿结果无法解析，决() 会保守判重写）；
 *   - 未知 id 回落 standard，不抛错。
 */
describe('审稿尺度', () => {
  it('三套内置尺度，id 唯一，默认项在首位', () => {
    expect(reviewToneIds()).toEqual(['standard', 'strict', 'lenient']);
    expect(new Set(reviewToneIds()).size).toBe(REVIEW_TONES.length);
    expect(REVIEW_TONES[0].id).toBe(DEFAULT_REVIEW_TONE_ID);
  });

  it('standard 与既有常量逐字一致（存量书零行为变化）', () => {
    const standard = reviewTone('standard');
    expect(standard.role).toBe(DEFAULT_REVIEW_ROLE);
    expect(standard.struct).toBe(DEFAULT_REVIEW_STRUCT);
    expect(reviewTone(undefined).role).toBe(DEFAULT_REVIEW_ROLE);
    expect(reviewTone(null).struct).toBe(DEFAULT_REVIEW_STRUCT);
    expect(reviewTone('不存在的尺度').id).toBe(DEFAULT_REVIEW_TONE_ID);
  });

  it('每套尺度都具备可解析的输出结构与可读的名称说明', () => {
    for (const tone of REVIEW_TONES) {
      expect(tone.label.length).toBeGreaterThan(0);
      expect(tone.hint.length).toBeGreaterThan(6);
      // 输出结构必须是合法 JSON 骨架（含 verdict），否则审稿结果解析不了
      expect(tone.struct).toContain('严格只输出 JSON');
      expect(tone.struct).toContain('"verdict"');
      expect(tone.struct).toContain('判定口径');
      // 身份段必须声明"用词类问题不用你报告"——那是 qc.ts 的职责
      expect(tone.role).toContain('由系统精确扫描');
    }
  });

  it('严格尺度把信息链问题纳入 P0；宽松尺度只拦三类硬伤', () => {
    expect(reviewTone('strict').struct).toContain('信息链断裂');
    expect(reviewTone('strict').struct).toContain('也判 P0');
    expect(reviewTone('lenient').struct).toContain('只有设定矛盾、原样重演前章、本章任务完全未推进');
    // 虚构结算与系统泄露在两套尺度里都仍是 P0（这是产品底线，不该被尺度放宽）
    expect(reviewTone('lenient').struct).toContain('虚构能力结算与系统泄露给他人仍判 P0');
  });
});