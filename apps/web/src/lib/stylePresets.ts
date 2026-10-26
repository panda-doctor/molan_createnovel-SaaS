/**
 * 文风预设（前端展示用）。
 *
 * id 必须与 packages/engine/src/style.ts 的 STYLE_PRESETS 完全一致：服务端会用
 * stylePresetIds() 校验，拼错会返回 400「文风预设不存在」，不会静默回落到默认文风。
 * 前端目前未依赖 @novel/engine（加依赖需同步刷新 package-lock，否则 npm ci 会失败），
 * 因此两侧各有一份常量，由 stylePresets.test.ts 与 engine 的 style.test.ts 分别钉住同一组 id。
 */

export interface StylePresetOption {
  id: string;
  label: string;
  hint: string;
}

export const DEFAULT_STYLE_PRESET = 'default';

export const STYLE_PRESET_OPTIONS: StylePresetOption[] = [
  { id: 'default', label: '沉稳白描', hint: '短句、动作与对话驱动，结尾留悬念' },
  { id: 'punchy', label: '高张力爽文', hint: '冲突前置、交锋密集，每章至少一次反打' },
  { id: 'tender', label: '细腻情感', hint: '写清「表面说的」与「心里想的」落差，冲突更克制' },
  { id: 'brisk', label: '轻快日常', hint: '生活细节与对话为主，压强低但每章仍推进线索' },
];

export function stylePresetLabel(id?: string | null): string {
  return STYLE_PRESET_OPTIONS.find((preset) => preset.id === id)?.label ?? STYLE_PRESET_OPTIONS[0].label;
}