import { describe, expect, it } from 'vitest';
import { DEFAULT_STYLE_BLOCK } from './constants';
import { DEFAULT_STYLE_PRESET_ID, STYLE_PRESETS, resolveStyleBlock, stylePreset, stylePresetIds } from './style';

describe('文风预设表', () => {
  it('id 唯一，且默认预设排在第一位', () => {
    const ids = stylePresetIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe(DEFAULT_STYLE_PRESET_ID);
    expect(ids.length).toBeGreaterThanOrEqual(3);
  });

  it('默认预设与历史 DEFAULT_STYLE_BLOCK 逐字一致（存量书零行为变化）', () => {
    expect(resolveStyleBlock(undefined)).toBe(DEFAULT_STYLE_BLOCK);
    expect(resolveStyleBlock(null)).toBe(DEFAULT_STYLE_BLOCK);
    expect(resolveStyleBlock('default')).toBe(DEFAULT_STYLE_BLOCK);
  });

  it('每个预设都是完整风格块，并写明两条用词红线（否则只会白跑重写）', () => {
    for (const preset of STYLE_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.hint.length).toBeGreaterThan(0);
      expect(preset.block).toContain('【风格基准');
      expect(preset.block).toContain('AI 套话词');
      expect(preset.block).toContain('引号外禁止出现第一人称');
    }
  });

  it('未知 id 回落到默认块，不抛错', () => {
    expect(resolveStyleBlock('nope')).toBe(DEFAULT_STYLE_BLOCK);
    expect(resolveStyleBlock('')).toBe(DEFAULT_STYLE_BLOCK);
    expect(stylePreset('nope').id).toBe(DEFAULT_STYLE_PRESET_ID);
  });

  it('取指定预设时返回它自己的块', () => {
    const punchy = STYLE_PRESETS.find((preset) => preset.id === 'punchy')!;
    expect(resolveStyleBlock('punchy')).toBe(punchy.block);
    expect(resolveStyleBlock('punchy')).not.toBe(DEFAULT_STYLE_BLOCK);
  });
});