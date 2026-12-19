/**
 * 题材画像：决定这本书到底需不需要“力量体系/系统面板”。
 *
 * 背景：旧 canon 骨架把 `worldview.power_system` 写成必填，硬性要求还要求“能力的代价”，
 * 于是现实/情感/历史题材也会被模型硬塞一个系统或金手指。这里把“题材 → 故事引擎”
 * 变成确定性判定，Prompt、校验、演示数据、章节注入全部以它为准。
 *
 * 判定优先级：genre 优先，自定义/空题材才看 topic；都不命中默认 realistic（宁可无系统）。
 */

export type StoryEngine = 'realistic' | 'speculative' | 'system';

export interface GenreProfile {
  engine: StoryEngine;
  label: string;
  /** 是否允许存在力量/修炼/异能体系（现实向=false） */
  hasPowerSystem: boolean;
  /** 是否允许游戏化系统 UI（面板/任务/积分/签到），仅系统流=true */
  allowsSystemUI: boolean;
  /** 注入 canon 提示词的题材边界 */
  canonGuidance: string;
  /** 注入单章提示词的题材边界 */
  chapterGuidance: string;
}

const SYSTEM_TERMS = /系统流|系统面板|任务面板|属性面板|金手指|签到|积分兑换|兑换商城|任务奖励/;
const SPECULATIVE_TERMS = /玄幻|仙侠|修真|修仙|武侠|异能|魔法|科幻|末世|无限流|副本|游戏|竞技|克苏鲁|诡秘|高武|灵气|超能力|星际|奇幻/;
const REALISTIC_TERMS = /都市世情|年代|历史|悬疑|推理|女频|甜宠|宅斗|职场|校园|现实|家庭|青春/;

/** 系统 UI 泄漏词：现实/幻想题材出现这些词即判定为污染。 */
export const SYSTEM_UI_LEAK_TERMS = /系统面板|任务面板|属性面板|金手指|签到|积分|兑换|系统提示|系统任务|系统存在|系统奖励|系统技能/;

/** “没有系统/禁止系统/绝不出现系统”这类否定句是安全约束，不算污染。 */
const NEGATED_SYSTEM = /(没有|禁止|不得|绝不|不出现|不存在|不可|不能)[^，。；]{0,10}(系统|面板|金手指|积分|兑换|签到)/;

export function isSystemLeakText(text: string): boolean {
  if (!SYSTEM_UI_LEAK_TERMS.test(text)) return false;
  if (NEGATED_SYSTEM.test(text)) return false;
  return true;
}

const GUIDANCE: Record<StoryEngine, { canon: string; chapter: string; label: string }> = {
  realistic: {
    label: '现实向 · 无系统',
    canon: '现实向：不存在系统、面板、金手指、异能、修仙、超能力；主角只能使用普通人的能力；冲突来自人物关系、职业、时代、案件、家庭；禁止系统提示音、任务、积分、兑换、签到。',
    chapter: '现实向：本章不得出现系统、面板、金手指、异能、修仙、超能力；冲突与解决必须符合现实逻辑。',
  },
  speculative: {
    label: '幻想向 · 力量体系',
    canon: '幻想向：允许力量/修炼/异能/魔法/科幻设定，但它是世界规则，不是游戏系统；禁止系统面板、任务、属性面板、积分兑换、签到；力量必须有代价和边界。',
    chapter: '幻想向：力量体系可以存在，但不得写成游戏系统；禁止系统面板、任务、积分、签到与属性数值界面。',
  },
  system: {
    label: '系统流 · 允许面板',
    canon: '系统流：允许系统面板、任务、积分、兑换、签到等 UI 化设定；系统必须有明确代价和边界，并按题材决定是否保密。',
    chapter: '系统流：允许系统面板/任务/积分等设定，但必须遵守 canon 中的代价与边界。',
  },
};

function profileFor(engine: StoryEngine): GenreProfile {
  const guide = GUIDANCE[engine];
  return {
    engine,
    label: guide.label,
    hasPowerSystem: engine !== 'realistic',
    allowsSystemUI: engine === 'system',
    canonGuidance: guide.canon,
    chapterGuidance: guide.chapter,
  };
}

function engineOf(text: string): StoryEngine | null {
  if (SYSTEM_TERMS.test(text)) return 'system';
  if (SPECULATIVE_TERMS.test(text)) return 'speculative';
  if (REALISTIC_TERMS.test(text)) return 'realistic';
  return null;
}

export function genreProfileFor(genre: string | null | undefined, topic?: string | null): GenreProfile {
  // 题材是作者明确选择的：命中后不再让 topic 覆盖，避免“选现实向却被系统流关键词带跑”。
  const fromGenre = engineOf(String(genre ?? '').trim());
  if (fromGenre) return profileFor(fromGenre);
  // 自定义/空题材：再看主题；仍无法判断则按现实向处理（默认不生成系统）。
  return profileFor(engineOf(String(topic ?? '')) ?? 'realistic');
}

/**
 * Writing Profile 存在时，以画像的 worldMechanism 为准（同一份 GUIDANCE，与 legacy 完全同型）；
 * 否则沿用按题材文本判定的 genreProfileFor。
 *
 * 作用：让"投影 canon / 金手指账本 / canon 骨架 / 章节题材边界"与画像说同一件事，
 * 不会出现「画像写 speculative、legacy 文本写 realistic」两套判断并存。
 */
export function effectiveGenreProfile(
  genre: string | null | undefined,
  topic: string | null | undefined,
  profile: { worldMechanism: StoryEngine } | null | undefined,
): GenreProfile {
  return profile ? profileFor(profile.worldMechanism) : genreProfileFor(genre, topic);
}

/** 该题材是否允许把 power_system 注入章节/账本。 */
export function hasPowerSystem(profile: GenreProfile): boolean {
  return profile.hasPowerSystem;
}

/** 把 canon 投影成可注入的版本：现实向删除力量体系，非系统流过滤系统 UI 规则。 */
export function projectCanonForPrompt<T extends Record<string, unknown>>(
  canon: T, profile: GenreProfile,
): T {
  if (profile.engine === 'system') return canon;
  const clone = JSON.parse(JSON.stringify(canon)) as Record<string, unknown>;
  const worldview = (clone.worldview ?? {}) as Record<string, unknown>;

  if (!profile.hasPowerSystem) {
    delete worldview.power_system;
  } else {
    const power = (worldview.power_system ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(power)) {
      if (isSystemLeakText(String(power[key] ?? ''))) delete power[key];
    }
  }

  const clean = (list: unknown): unknown => {
    if (!Array.isArray(list)) return list;
    return list.filter((item) => !isSystemLeakText(JSON.stringify(item)));
  };
  worldview.core_rules = clean(worldview.core_rules);
  clone.worldview = worldview;
  clone.invariant_rules = clean(clone.invariant_rules);
  clone.behavior_principles = clean(clone.behavior_principles);
  return clone as T;
}

/** 返回第一条系统 UI 泄漏文本；没有则 null。用于 canon 校验与提示。 */
export function findSystemLeak(canon: Record<string, unknown>): string | null {
  const worldview = (canon.worldview ?? {}) as Record<string, unknown>;
  const texts: string[] = [];
  const power = (worldview.power_system ?? {}) as Record<string, unknown>;
  for (const value of Object.values(power)) texts.push(String(value ?? ''));
  for (const list of [worldview.core_rules, canon.invariant_rules, canon.behavior_principles]) {
    if (Array.isArray(list)) {
      for (const item of list) texts.push(typeof item === 'string' ? item : JSON.stringify(item));
    }
  }
  for (const text of texts) {
    if (isSystemLeakText(text)) return text.slice(0, 120);
  }
  return null;
}

export function powerSystemFilled(canon: Record<string, unknown>): boolean {
  const power = ((canon.worldview as Record<string, unknown> | undefined)?.power_system ?? {}) as Record<string, unknown>;
  return Object.values(power).some((value) => String(value ?? '').trim().length > 0);
}
