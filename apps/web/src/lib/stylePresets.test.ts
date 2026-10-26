import { describe, expect, it } from 'vitest';
import { DEFAULT_STYLE_PRESET, STYLE_PRESET_OPTIONS, stylePresetLabel } from './stylePresets';
import { DEFAULT_BOOK_FORM } from './newBookValidation';

describe('文风预设（前端）', () => {
  it('id 与 engine 的 STYLE_PRESETS 一致，且默认项在首位', () => {
    expect(STYLE_PRESET_OPTIONS.map((preset) => preset.id)).toEqual(['default', 'punchy', 'tender', 'brisk']);
    expect(STYLE_PRESET_OPTIONS[0].id).toBe(DEFAULT_STYLE_PRESET);
  });

  it('新建表单的默认预设是合法选项', () => {
    expect(STYLE_PRESET_OPTIONS.some((preset) => preset.id === DEFAULT_BOOK_FORM.stylePreset)).toBe(true);
  });

  it('每项都有可读的名称与说明', () => {
    for (const preset of STYLE_PRESET_OPTIONS) {
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.hint.length).toBeGreaterThan(6);
    }
  });

  it('未知 id 回落到默认预设的名称，不显示空白', () => {
    expect(stylePresetLabel('nope')).toBe(STYLE_PRESET_OPTIONS[0].label);
    expect(stylePresetLabel(null)).toBe(STYLE_PRESET_OPTIONS[0].label);
    expect(stylePresetLabel('punchy')).toBe('高张力爽文');
  });
});