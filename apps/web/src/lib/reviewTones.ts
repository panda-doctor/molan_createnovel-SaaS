/**
 * 审稿尺度（前端展示用）。
 *
 * id 必须与 packages/engine/src/review-tone.ts 的 REVIEW_TONES 一致：服务端用
 * reviewToneIds() 校验，拼错会被 zod 拒绝（400），不会静默回落。
 * 前端未依赖 @novel/engine（加依赖需同步刷新 lockfile），因此两侧各有一份常量，
 * 由本文件的测试钉住同一组 id。
 */

export interface ReviewToneOption {
  id: string;
  label: string;
  hint: string;
}

export const DEFAULT_REVIEW_TONE = 'standard';

export const REVIEW_TONE_OPTIONS: ReviewToneOption[] = [
  { id: 'standard', label: '标准', hint: '签约编辑口径，只看硬伤（默认）' },
  { id: 'strict', label: '严格', hint: '悬疑/推理向：信息链与因果链按最严口径审' },
  { id: 'lenient', label: '宽松', hint: '日常/轻松向：只拦真正的硬伤，不因文风触发重写' },
];

export function reviewToneLabel(id?: string | null): string {
  return REVIEW_TONE_OPTIONS.find((tone) => tone.id === id)?.label ?? REVIEW_TONE_OPTIONS[0].label;
}