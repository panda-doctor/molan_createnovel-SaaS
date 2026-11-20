/**
 * 可覆盖的提示词文本段。
 *
 * 背景（改造前的实测）：设定卡提示词有 92.7% 是固定文本、卷蓝图 65.1%、单章正文只有 21%。
 * 固定文本里的 JSON 骨架与硬性要求直接决定了人物长什么样——模型在低温下照抄骨架，
 * 于是不同书的人物趋同。把这几块抽成"可覆盖段"，是为了让它们可以不改代码就调整，
 * 同时**保留零覆盖时的逐字一致**（安全不变量 S1，由 prompts.snapshot.test.ts 锁定）。
 *
 * 占位符：段文本里可以出现 {{totalVolumes}} / {{characterRoles}}，渲染时由代码替换。
 * 出现未识别的占位符会直接抛错——宁可失败，也不要把带 {{...}} 的半成品提示词发给模型。
 */
import type { GenreProfile } from './genre-profile';

export interface PromptOverrides {
  /** 设定卡的 JSON 骨架（含"输出结构（字段名完全一致…）"引导句） */
  canonSkeleton?: string;
  /** 设定卡的 7 条硬性要求（不含【硬性要求】标题行） */
  canonRequirements?: string;
  /** 卷蓝图的要求行（含【要求】前缀） */
  blueprintRequirements?: string;
  /** 摘要提示词的规格说明（不含【章节正文】段） */
  summarySpec?: string;
}

/** 段文本支持的占位符（覆盖时必须保留，否则动态值会丢失） */
export const SEGMENT_VARS = ['totalVolumes', 'characterRoles'] as const;

export const DEFAULT_CANON_SKELETON = `输出结构（字段名完全一致，值用中文，每项一句话）：
{
  "worldview": {
    "era_and_region": {"era": "年代", "region": "地点", "society": "社会阶层", "atmosphere": "时代氛围"},
    "core_rules": [{"rule": "规则", "applicable_to": "约束对象", "irreversible": true}],
    "power_system": {"acquire": "力量/积分获取规则", "redeem": "使用规则", "cost": "代价规则", "bottom_line": "底层底线"},
    "scenes": [{"id": "S01", "name": "场景名", "appearance": "外观", "function": "剧情功能", "hidden_info": "隐藏信息"}],
    "social_networks": [{"org": "势力名", "stance": "对主线态度", "power": "势力范围"}],
    "tone": {"narrative": "叙事基调", "pacing": "节奏", "suspense_style": "爽点/情绪风格"}
  },
  "protagonist_team": [
    {"id": "C01", "role": "主角", "name": "姓名", "personality": "性格", "speech_style": "说话方式", "deep_motivation": "深层动机", "appearance_signature": "一个标志性外貌细节", "growth_arc": ["起点", "转折", "终点"]},
    {"id": "C02", "role": "配角", "name": "姓名", "personality": "性格", "speech_style": "说话方式", "deep_motivation": "深层动机", "appearance_signature": "一个标志性外貌细节", "growth_arc": ["起点", "转折", "终点"]}
  ],
  "antagonist_profiles": [{"id": "C90", "role": "反派", "name": "姓名", "motivation_table": {"想要": "", "害怕": "", "软肋": ""}, "mask_identity": "公开身份", "vulnerability": "弱点"}],
  "main_line": {"overall_goal": "全书总目标", "stages": [{"volume_range": [1, 5], "stage_goal": "阶段目标"}]},
  "invariant_rules": ["至少 4 条不可违背的世界观/行为禁则"],
  "behavior_principles": ["主角行为准则，3-5 条"]
}`;

export const DEFAULT_CANON_REQUIREMENTS = `1. 主角必须平凡但有明确欲望，能力必须有边界与代价，禁止无代价全能。
2. 反派动机必须自洽可共情，禁止纯工具人。
3. invariant_rules 必须包含"能力的代价"和"绝不能做的事"各一条。
4. main_line.stages 的 volume_range 必须覆盖 1 到 {{totalVolumes}} 全部卷。
5. 所有名字使用中文，同一实体全书只有一个名字。
6. protagonist_team 至少 2 人（1 名主角 + 至少 1 名配角）；role 只能取{{characterRoles}}之一；每人的 personality / speech_style / deep_motivation / appearance_signature / growth_arc 都必须填写，不得留空。
7. 人物必须具体到不可替换：每人的 personality 至少含 1 个可观察的行为习惯或自相矛盾之处；appearance_signature 必须与其身份/处境/经历绑定（换个角色就不成立）；speech_style 必须给出可直接辨认的口头禅、句长或称呼习惯。`;

/** 现实向：没有力量体系，冲突来自现实关系、职业、时代与案件。 */
export const REALISTIC_CANON_SKELETON = `输出结构（字段名完全一致，值用中文，每项一句话）：
{
  "worldview": {
    "era_and_region": {"era": "年代", "region": "地点", "society": "社会阶层", "atmosphere": "时代氛围"},
    "core_rules": [{"rule": "现实规则", "applicable_to": "约束对象", "irreversible": true}],
    "scenes": [{"id": "S01", "name": "场景名", "appearance": "外观", "function": "剧情功能", "hidden_info": "隐藏信息"}],
    "social_networks": [{"org": "势力名", "stance": "对主线态度", "power": "势力范围"}],
    "tone": {"narrative": "叙事基调", "pacing": "节奏", "suspense_style": "爽点/情绪风格"}
  },
  "protagonist_team": [
    {"id": "C01", "role": "主角", "name": "姓名", "personality": "性格", "speech_style": "说话方式", "deep_motivation": "深层动机", "appearance_signature": "一个标志性外貌细节", "growth_arc": ["起点", "转折", "终点"]},
    {"id": "C02", "role": "配角", "name": "姓名", "personality": "性格", "speech_style": "说话方式", "deep_motivation": "深层动机", "appearance_signature": "一个标志性外貌细节", "growth_arc": ["起点", "转折", "终点"]}
  ],
  "antagonist_profiles": [{"id": "C90", "role": "反派", "name": "姓名", "motivation_table": {"想要": "", "害怕": "", "软肋": ""}, "mask_identity": "公开身份", "vulnerability": "弱点"}],
  "main_line": {"overall_goal": "全书总目标", "stages": [{"volume_range": [1, 5], "stage_goal": "阶段目标"}]},
  "invariant_rules": ["至少 4 条不可违背的现实逻辑/行为禁则"],
  "behavior_principles": ["主角行为准则，3-5 条"]
}`;

/** 幻想向：可以有力量体系，但它是世界规则，不是游戏系统。 */
export const SPECULATIVE_CANON_SKELETON = DEFAULT_CANON_SKELETON.replace(
  '"power_system": {"acquire": "力量/积分获取规则", "redeem": "使用规则", "cost": "代价规则", "bottom_line": "底层底线"},',
  '"power_system": {"acquire": "力量/资源获取规则（世界规则，不是游戏系统）", "redeem": "使用规则", "cost": "代价规则", "bottom_line": "底层底线"},',
);

export const REALISTIC_CANON_REQUIREMENTS = `1. 主角是普通人，只能依靠自身能力、关系与选择推进故事；禁止无代价全能。
2. 反派动机必须自洽可共情，禁止纯工具人。
3. invariant_rules 必须包含"现实逻辑底线"和"绝不能做的事"各一条。
4. main_line.stages 的 volume_range 必须覆盖 1 到 {{totalVolumes}} 全部卷。
5. 所有名字使用中文，同一实体全书只有一个名字。
6. protagonist_team 至少 2 人（1 名主角 + 至少 1 名配角）；role 只能取{{characterRoles}}之一；每人的 personality / speech_style / deep_motivation / appearance_signature / growth_arc 都必须填写，不得留空。
7. 人物必须具体到不可替换：每人的 personality 至少含 1 个可观察的行为习惯或自相矛盾之处；appearance_signature 必须与其身份/处境/经历绑定（换个角色就不成立）；speech_style 必须给出可直接辨认的口头禅、句长或称呼习惯。
8. 本作是现实向：禁止系统、面板、金手指、异能、修仙、超能力；禁止系统提示音、任务、积分、兑换、签到；冲突来自人物关系、职业、时代、案件与家庭。`;

export const SPECULATIVE_CANON_REQUIREMENTS = `1. 主角必须有明确欲望；力量必须有边界与代价，禁止无代价全能。
2. 反派动机必须自洽可共情，禁止纯工具人。
3. invariant_rules 必须包含"力量的代价"和"绝不能做的事"各一条。
4. main_line.stages 的 volume_range 必须覆盖 1 到 {{totalVolumes}} 全部卷。
5. 所有名字使用中文，同一实体全书只有一个名字。
6. protagonist_team 至少 2 人（1 名主角 + 至少 1 名配角）；role 只能取{{characterRoles}}之一；每人的 personality / speech_style / deep_motivation / appearance_signature / growth_arc 都必须填写，不得留空。
7. 人物必须具体到不可替换：每人的 personality 至少含 1 个可观察的行为习惯或自相矛盾之处；appearance_signature 必须与其身份/处境/经历绑定（换个角色就不成立）；speech_style 必须给出可直接辨认的口头禅、句长或称呼习惯。
8. 力量体系是世界规则，不是游戏系统：禁止系统面板、任务、属性面板、积分兑换、签到；力量必须付代价。`;

/** 按题材画像选择 canon 骨架；默认保持 system，兼容旧调用。 */
export function canonSkeletonFor(profile: GenreProfile): string {
  if (profile.engine === 'realistic') return REALISTIC_CANON_SKELETON;
  if (profile.engine === 'speculative') return SPECULATIVE_CANON_SKELETON;
  return DEFAULT_CANON_SKELETON;
}

export function canonRequirementsFor(profile: GenreProfile): string {
  if (profile.engine === 'realistic') return REALISTIC_CANON_REQUIREMENTS;
  if (profile.engine === 'speculative') return SPECULATIVE_CANON_REQUIREMENTS;
  return DEFAULT_CANON_REQUIREMENTS;
}

export const DEFAULT_BLUEPRINT_REQUIREMENTS = `【要求】
1) chapters 必须覆盖本卷每一章，值是对象；不允许用字符串任务或省略任何章。
2) 每章 task 是一句话的核心事件；relationship_change 必须给 2 个当事人，并写清 from→to；本章必须真的发生这个关系变化；characters 给 2–6 个本章出场人物，clues 给 0–5 条本章线索/道具（每条 2–30 字），scenes 给 1–3 个本章场景/地点（每个 2–40 字）。
3) conflict_level 取 0–4：日常章 ≤2，至少 1/3 章节是低冲突；4 只能放在本卷后 25% 或卷末。
4) ending.mode 取 action/object/decision/emotion/reveal/quiet；ending.note 是具体收尾动作、物件或画面（6–80 字），禁止疑问句；相邻章节不得用同一种 ending.mode。
5) hook 只能是 null 或对象：intensity 1/2、kind（information/threat/decision/reversal）、note、tied_to。强钩子 intensity=2 只能用于 conflict_level≥3，不能相邻出现，整卷最多 ceil(章数/4)+1 个；tied_to 必须包含 relationship_change.characters 中至少一个名字。
6) 普通章默认 hook=null；不要为了制造钩子新增短信、电话、新人物、新线索。
7) volume_cliffhanger 只用于卷末，不要求每章都有。
8) 若提供【上一卷交接】，第 1 章必须直接承接其卷末悬念/末章状态/人物当前关系；禁止另起无关故事、重置关系或重新调查已解决事件。`;

export const DEFAULT_SUMMARY_SPEC = `请为以下小说章节输出两行内容，不要任何额外解释、不要编号：
第一行：章节标题（8-14 字，不含"第N章"，具体、有画面感、带一点悬念）
第二行起：150-250 字客观摘要，概括关键事件与剧情进展、记录出场人物状态变化、记录伏笔线索，客观描述不评价不抒情。`;

/**
 * 渲染段文本：替换已知占位符。
 * 未识别的 {{xxx}} 直接抛错——这类错误如果静默通过，会变成发给模型的畸形提示词。
 */
export function renderSegment(text: string, vars: Record<string, string> = {}): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) => {
    if (!(name in vars)) throw new Error(`提示词段含未知占位符 ${match}`);
    return vars[name];
  });
}

/** 校验一段可覆盖文本是否合法（CLI 与解析器共用）：占位符合法、非空、长度可控。 */
export function validateSegmentText(text: string, maxChars = 20_000): string[] {
  const issues: string[] = [];
  if (!text.trim()) issues.push('内容为空');
  if (text.length > maxChars) issues.push(`长度 ${text.length} 超过上限 ${maxChars}`);
  const unknown = [...text.matchAll(/\{\{(\w+)\}\}/g)]
    .map((match) => match[1])
    .filter((name) => !(SEGMENT_VARS as readonly string[]).includes(name));
  if (unknown.length) issues.push(`含未知占位符：${[...new Set(unknown)].join('、')}`);
  if (/\{\{[^}]*$/.test(text)) issues.push('存在未闭合的占位符');
  return issues;
}