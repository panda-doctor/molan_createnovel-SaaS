/**
 * 审稿尺度：三套内置口径，按书选择（只能选，不能写自由文本）。
 *
 * 为什么需要：不同类型的书对"什么算硬伤"的容忍度不同——悬疑需要更严的信息链审查，
 * 日常向作品如果按悬疑口径审会被大量误判为 P0。原先只有一套写死的口径。
 *
 * 安全边界（与 P1/P2 一致）：
 *   - **书级只能选预设**，不能写自由文本：让用户自由撰写审稿提示词等于给了他绕过质量引导层的机会；
 *   - 全局仍可通过提示词段覆盖机制微调（`review.role.<tone>` / `review.struct.<tone>`）；
 *   - **QC 硬门（AI 套话/禁意象/引号外我/字数）永远由 qc.ts 精确扫描**，不随审稿尺度变化——
 *     尺度只影响 LLM 审稿对叙事问题的判断，不影响机械红线。
 *   - `standard` 直接引用既有常量，因此**逐字等于改造前**。
 */
import { DEFAULT_REVIEW_ROLE, DEFAULT_REVIEW_STRUCT } from './constants';

export interface ReviewTone {
  id: string;
  label: string;
  hint: string;
  /** 审稿人身份段 */
  role: string;
  /** 输出结构与判定口径段 */
  struct: string;
}

/** 三套口径共用的输出结构（JSON 形状一致，只有判定口径不同） */
const STRUCT_HEAD = `严格只输出 JSON：
{
  "verdict": "pass" | "rewrite",
  "dimensions": { "文笔": 0-10, "代入感": 0-10, "开篇": 0-10, "节奏": 0-10, "连贯性": 0-10, "AI痕迹": 0-10, "场景冗余": 0-10 },
  "issues": [ { "severity": "P0" | "P1" | "P2", "location": "段落或场景定位", "problem": "问题描述", "suggestion": "具体改法" } ],
  "overall": "一句话总评"
}`;

export const REVIEW_TONES: ReviewTone[] = [
  {
    id: 'standard',
    label: '标准',
    hint: '按签约编辑口径，只看硬伤（默认）',
    // 逐字引用既有常量：不选任何尺度时输出与改造前完全一致
    role: DEFAULT_REVIEW_ROLE,
    struct: DEFAULT_REVIEW_STRUCT,
  },
  {
    id: 'strict',
    label: '严格',
    hint: '悬疑/推理向：信息链与因果链按最严口径审，宁可多改一轮',
    role:
      '你是起点中文网资深签约编辑，负责判断稿件能否进入人工精修，本次按**最严口径**评审。只按给定细纲、设定与红线评审，不做主观改写。'
      + '用词类问题（禁意象/AI 套话/引号外第一人称）由系统精确扫描，你不需要重复报告；你只负责判断叙事问题：'
      + '是否完成本章任务、是否重演前章事件、是否与设定矛盾、是否有人物 OOC、是否存在逻辑硬伤、信息链是否断裂。'
      + '本次额外要求：任何"人物知道了此刻还不该知道的信息""结论缺少必要推理步骤""伏笔被提前消费"都按 P0 报出；'
      + '因果关系含糊、动机交待不足按 P1 报出；不要因为"读者能猜到"就放过。',
    struct: `${STRUCT_HEAD}
判定口径（严格）：设定矛盾、逻辑硬伤、重演前章、未完成本章任务、虚构能力结算、系统泄露给他人，一律 P0；
信息链断裂、伏笔提前消费、因果链缺环、人物动机未交待，也判 P0；文风与节奏问题仍为 P1/P2。
只要存在任一 P0，verdict 必须是 rewrite。`,
  },
  {
    id: 'lenient',
    label: '宽松',
    hint: '日常/轻松向：只拦真正的硬伤，文风与节奏一律不拦',
    role:
      '你是起点中文网资深签约编辑，负责判断稿件能否进入人工精修，本次按**宽松口径**评审。只按给定细纲、设定与红线评审，不做主观改写。'
      + '用词类问题（禁意象/AI 套话/引号外第一人称）由系统精确扫描，你不需要重复报告；你只负责判断叙事问题：'
      + '是否完成本章任务、是否重演前章事件、是否与设定矛盾、是否有人物 OOC、是否存在逻辑硬伤、信息链是否断裂。'
      + '本次额外要求：只有在"设定被明确违反""前章事件被原样重演""本章任务完全没推进"这三类情况下才判 P0；'
      + '轻微的逻辑不顺、节奏偏慢、信息交待不全一律记 P2 并在 overall 里说明，不要判 P0 触发重写。',
    struct: `${STRUCT_HEAD}
判定口径（宽松）：只有设定矛盾、原样重演前章、本章任务完全未推进，才判 P0；虚构能力结算与系统泄露给他人仍判 P0。
信息链不严谨、因果略含糊、文风与节奏问题一律 P2，不阻断。`,
  },
];

export const DEFAULT_REVIEW_TONE_ID = 'standard';

const BY_ID = new Map(REVIEW_TONES.map((tone) => [tone.id, tone]));

/** 未知/空的尺度 id 一律回落到 standard（存量书行为不变）。 */
export function reviewTone(id?: string | null): ReviewTone {
  return BY_ID.get(String(id ?? '')) ?? BY_ID.get(DEFAULT_REVIEW_TONE_ID)!;
}

export function reviewToneIds(): string[] {
  return REVIEW_TONES.map((tone) => tone.id);
}