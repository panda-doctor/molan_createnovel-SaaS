/**
 * 书级策略：把原先硬编码在生成流程里的两个参数变成按书可配。
 *
 * 为什么需要：
 *   - 「每章注入 2 人 + 每 3 章换 1 名反派」是写死的（engine/cast.ts），
 *     写群像的书永远只能每章出现 2-3 个人；
 *   - 「近 3 章摘要」也是写死的（generation.ts），长书想省 token 或想拉长记忆窗口都改不了。
 *
 * 安全/可靠性约定：
 *   - **默认值等于改造前的硬编码行为**，不配置的书输出逐字不变；
 *   - 所有字段都做类型与范围夹紧，脏数据不会让注入人数或摘要长度失控；
 *   - 解析失败不抛错（不同于提示词段：这里坏数据只影响"配比"这类软参数，
 *     回落到默认值即可，且不影响生成正确性）。
 */
import { DEFAULT_CAST_POLICY, DEFAULT_REVIEW_TONE_ID, normalizeCastPolicy, reviewTone, reviewToneIds, type CastPolicy } from '@novel/engine';

export interface BookPolicies {
  memory: {
    /** 注入最近几章的摘要；0 = 不注入（长书省 token，但一致性会变弱） */
    recentChapters: number;
  };
  cast: CastPolicy;
  review: {
    /** 审稿尺度 id（见 engine/review-tone.ts）；只能选预设，不能写自由文本 */
    tone: string;
  };
}

export const DEFAULT_BOOK_POLICIES: BookPolicies = {
  memory: { recentChapters: 3 },
  cast: DEFAULT_CAST_POLICY,
  review: { tone: DEFAULT_REVIEW_TONE_ID },
};

/** 记忆窗口上限：再多也超过模型该看的分量，且会挤掉细纲与红线的注意力。 */
export const MAX_RECENT_CHAPTERS = 10;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 逐字段夹紧；未知字段忽略，缺失字段回落默认值。 */
export function normalizeBookPolicies(raw: unknown): BookPolicies {
  const input = asRecord(raw);
  const memory = asRecord(input.memory);
  const rawRecent = typeof memory.recentChapters === 'number' ? memory.recentChapters : Number(memory.recentChapters);
  const recentChapters = Number.isFinite(rawRecent)
    ? Math.min(MAX_RECENT_CHAPTERS, Math.max(0, Math.trunc(rawRecent)))
    : DEFAULT_BOOK_POLICIES.memory.recentChapters;

  return {
    memory: { recentChapters },
    cast: normalizeCastPolicy(asRecord(input.cast) as Partial<CastPolicy>),
    // 未知尺度回落 standard；这里不抛错（配比类软参数坏数据回落即可，不影响生成正确性）
    review: { tone: reviewTone(String(asRecord(input.review).tone ?? '')).id },
  };
}

/** 只有与默认值不同才写库：避免存量书因为多了一列 NULL→{} 而产生无意义的差异。 */
export function isDefaultPolicies(policies: BookPolicies): boolean {
  return policies.memory.recentChapters === DEFAULT_BOOK_POLICIES.memory.recentChapters
    && policies.cast.always === DEFAULT_CAST_POLICY.always
    && policies.cast.rotate === DEFAULT_CAST_POLICY.rotate
    && policies.cast.rotateVillainEvery === DEFAULT_CAST_POLICY.rotateVillainEvery
    && policies.review.tone === DEFAULT_BOOK_POLICIES.review.tone;
}

export { reviewToneIds };