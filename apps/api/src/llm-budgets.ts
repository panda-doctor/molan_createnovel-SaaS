/**
 * LLM 输出预算集中表（P1）。
 *
 * 为什么集中：过去每个调用点各写一个 maxTokens，改一处漏一处；
 * 截断/空输出时也无法判断"是预算不够还是模型抽风"。
 * 预算只是**请求上限**，实际值还会被 provider 能力与 `LLM_MAX_OUTPUT_TOKENS` 夹住。
 */
export const LLM_BUDGETS = {
  /** 卷蓝图：结构化章节节拍（关系变化/冲突/结尾/钩子） */
  blueprint: 8192,
  /** 设定卡：世界观 + 主线 + 主角团 + 铁律，JSON */
  canon: 8192,
  /** 正文初稿 */
  chapter: 8192,
  /** 审稿报告 JSON */
  review: 6000,
  /** 重写正文 */
  rewrite: 8192,
  /** 结尾定向修复（只重写最后 1–2 段） */
  endingRepair: 1200,
  /** 故事结构检查（单卷节点摘要，JSON） */
  storyCheck: 4000,
  /** 章节摘要 */
  summary: 1200,
  /** 卷级概要 / 人物状态 */
  memorySummary: 4096,
} as const;

export type LlmBudgetKind = keyof typeof LLM_BUDGETS;

/** 截断/预算耗尽时，允许把上限放大到原来的 1.5 倍再试一次。 */
export const LLM_BUDGET_ESCALATION = 1.5;

export function budgetFor(kind: LlmBudgetKind): number {
  return LLM_BUDGETS[kind];
}
