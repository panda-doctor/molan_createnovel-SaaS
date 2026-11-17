/**
 * 章末收束节奏：普通章自然落地，强悬念只放在关键节点。
 *
 * 背景：平台块/文风块/卷蓝图要求里都写着“章末留硬钩子”“结尾落悬念”，
 * 模型于是每章都用疑问或未完成动作吊胃口。这里把“什么时候允许强悬念”
 * 变成唯一口径，正文、审稿、重写共用。
 */

/** 约每几章允许一个强悬念节点（卷末额外例外）。 */
export const STRONG_HOOK_EVERY = 4;

export interface EndingOptions {
  /** 每卷章数；<=0 时不做卷内取模 */
  volumeSize: number;
  /** 全书总章数；用于识别最后一章 */
  totalChapters: number;
}

export function isKeyEndingNode(chapterIndex: number, opts: EndingOptions): boolean {
  const index = Math.max(0, Math.floor(chapterIndex));
  if (!index) return false;
  const volumeSize = Math.max(0, Math.floor(opts.volumeSize));
  const total = Math.max(0, Math.floor(opts.totalChapters));
  const isVolumeEnd = (total > 0 && index === total) || (volumeSize > 0 && index % volumeSize === 0);
  return isVolumeEnd || index % STRONG_HOOK_EVERY === 0;
}

/**
 * 返回注入正文/审稿/重写提示词的“本章结尾口径”。
 * 普通章是硬约束；关键节点只是“允许”，不是必须留悬念。
 */
export function endingGuidanceFor(chapterIndex: number, opts: EndingOptions): string {
  if (isKeyEndingNode(chapterIndex, opts)) {
    return '本章是关键剧情节点：先完成本章的关系变化与小情节闭环，再决定是否留一个轻度伏笔或强悬念；'
      + '不得用疑问句或省略号硬收，不得为了吊胃口强行新增人物、冲突或线索；卷末章节要先收束本卷当前冲突。';
  }
  return '本章不是关键悬念节点：结尾必须自然收束，用具体动作、物件、环境细节或当下情绪停住；'
    + '完成本章的关系变化与小情节闭环；禁止疑问句或省略号吊胃口，'
    + '禁止在结尾强行新增人物、冲突或线索。';
}
