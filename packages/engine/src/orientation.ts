/**
 * 人设取向：生成 canon 时随机挑一条注入提示词，用来降低跨书同质化。
 *
 * 为什么需要：canon 提示词的硬性要求与骨架示例都是固定的，模型在 temperature 0.5 下
 * 会稳定地往最常见的人设上靠（一男主 + 一女主 + 通用标签）。给一个「本次侧重」的取向，
 * 能在不改动硬性要求的前提下把生成结果推开。
 *
 * 随机性放在调用方（apps/api 的 canon 任务），本模块只提供池子与选择函数，保持纯函数可测。
 */

export const ORIENTATIONS = [
  '悬疑驱动：把人物动机藏进信息差，用「他知道什么、隐瞒什么」来立人',
  '群像视角：主角身边的人各有独立目标，人物之间的关系比单个角色更重要',
  '职业细节：用具体的行业流程、行话与操作规范塑造人物，而不是堆性格形容词',
  '反套路开局：避开该题材最常见的开场处境，从一个不寻常的日常切口进入',
  '时代印记：人物的选择被具体的年代、地域与家庭经济状况推着走',
  '代价优先：每个人的能力或资源都对应一笔明确且不可撤销的账',
  '关系张力：以一段已经破裂或正在破裂的关系作为人物弧线的起点',
  '灰色立场：主要人物都做过至少一件说不清对错的事，避免善恶二分',
  '沉默冲突：矛盾主要靠行动与留白推进，人物很少把动机说出口',
  '专业对抗：反派与主角在同一套规则里竞争，靠规则细节分胜负',
  '成长代价：主角每获得一次进步，都要失去一样具体的东西',
  '日常底色：用大量具体生活细节承载冲突，避免戏剧化场景堆叠',
] as const;

export type Orientation = (typeof ORIENTATIONS)[number];

/** 随机取一条；需要可复现时传入固定值的 random（测试用）。 */
export function randomOrientation(random: () => number = Math.random): Orientation {
  const raw = Math.floor(random() * ORIENTATIONS.length);
  const index = Math.min(ORIENTATIONS.length - 1, Math.max(0, Number.isFinite(raw) ? raw : 0));
  return ORIENTATIONS[index];
}