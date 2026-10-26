import { CHARACTER_ROLES } from './cast';
import { DEFAULT_STYLE_BLOCK, PLATFORM_BLOCKS } from './constants';
import type { ChapterPromptInput } from './types';

/** 单章正文提示词。等价于 novel-volume-prod.js:394-403，但书名/账本/平台块全部参数化。 */
export function buildChapterPrompt(input: ChapterPromptInput): string {
  const platform = input.platformBlock ?? PLATFORM_BLOCKS.generic;
  const style = input.styleBlock ?? DEFAULT_STYLE_BLOCK;
  const ledger = input.ledgerText
    ? `\n【金手指账本（严格一致，不得虚构结算）】${input.ledgerText}`
    : '';
  return [
    `你是签约级网文作者，正在写《${input.bookTitle}》第${input.chapterIndex}章正文（第三人称有限视角，只输出正文，不要标题/编号/解释）。`,
    input.chapterIndex <= 3
      ? '【黄金三章·硬性】前 100 字必须出现冲突、异常或强动作；禁止环境铺陈开场；本章必须让读者明确主角想要什么、阻力是什么。'
      : '',
    style,
    platform,
    `【全书设定（精简，必须遵守）】${input.canonText}`,
    `【本章出场人物·完整档案（性格/说话方式/关系/背景必须严格贴合，不得写成类型模板）】${input.castText}`,
    `【前文记忆（最近3章摘要，严格承接其结尾状态，禁止重演前文事件）】${input.prevSummaries || '无'}`,
    `【本章细纲（按场景顺序推进，可丰富细节，禁止偏离、禁止跳场景）】${input.outlineText}`,
    `【本章任务】${input.chapterTask || '按细纲推进'}`,
    `【红线】${input.redlineText}${ledger}`,
    `【字数】总字数（去空白）${input.targetWords.min}-${input.targetWords.max}字。`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 卷蓝图提示词：为缺失 chapter_plan 的卷现场生成逐章分工。 */
export function buildBlueprintPrompt(args: {
  bookTitle: string;
  volumeIndex: number;
  startChapter: number;
  endChapter: number;
  chapterCount: number;
  mainLineGoal: string;
  stageText: string;
  ledgerText?: string;
}): string {
  const { bookTitle, volumeIndex, startChapter, endChapter, chapterCount, mainLineGoal, stageText } = args;
  const chapterKeys = Array.from({ length: chapterCount }, (_, i) => startChapter + i)
    .map((n) => `"${n}":"任务"`)
    .join(', ');
  return [
    `你是签约级网文主编。为《${bookTitle}》第${volumeIndex}卷（ch${startChapter}-${endChapter}，共${chapterCount}章）编写卷级执行蓝图。`,
    `【全书主线】${mainLineGoal}`,
    `【主线阶段】${stageText.slice(0, 2500)}`,
    '【要求】1) 每章一个递进任务（核心事件/新增信息/与上章因果/结尾钩子），严禁重演；2) 卷内冲突逐章升级，卷末为最高潮；3) 同一事件、同一危机、同一人物冲突在卷内只出现一次；4) 新角色首次出场必须包含结识过程；5) 主角视角占绝对主导。',
    args.ledgerText ? `【金手指规则】${args.ledgerText}` : '',
    `严格只输出 JSON：{"title":"卷标题","theme":"主题一句话","chapters":{${chapterKeys}}, "volume_cliffhanger":"卷末悬念"}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 建书提示词：产出不可变 canon（世界观/人物/主线/铁律）。 */
export function buildCanonPrompt(args: {
  topic: string;
  genre: string;
  platform: string;
  coreSetting: string;
  totalChapters: number;
  volumeSize: number;
  wordsPerChapter: number;
  cast?: string;
  /** 本次人设取向（见 orientation.ts）；不传则不加该段 */
  orientation?: string;
}): string {
  const { topic, genre, platform, coreSetting, totalChapters, volumeSize, wordsPerChapter, cast, orientation } = args;
  return `你是签约级网文世界观架构师，擅长「${genre}」题材。请基于输入设计全书不可变设定卡（canon），严格只输出一个合法 JSON 对象，不要任何解释或 markdown 代码块。

【主题】${topic}
【类型】${genre}
【目标平台】${platform}
【核心设定】${coreSetting}
【总章数】${totalChapters}
【每卷章数】${volumeSize}
【单章目标字数】${wordsPerChapter}

${orientation ? `【本次人设取向】在满足全部硬性要求的前提下，本次生成请侧重：${orientation}` : ''}

输出结构（字段名完全一致，值用中文，每项一句话）：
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
}

【硬性要求】
1. 主角必须平凡但有明确欲望，能力必须有边界与代价，禁止无代价全能。
2. 反派动机必须自洽可共情，禁止纯工具人。
3. invariant_rules 必须包含"能力的代价"和"绝不能做的事"各一条。
4. main_line.stages 的 volume_range 必须覆盖 1 到 ${Math.ceil(totalChapters / volumeSize)} 全部卷。
5. 所有名字使用中文，同一实体全书只有一个名字。
6. protagonist_team 至少 2 人（1 名主角 + 至少 1 名配角）；role 只能取「${CHARACTER_ROLES.join('」「')}」之一；每人的 personality / speech_style / deep_motivation / appearance_signature / growth_arc 都必须填写，不得留空。
7. 人物必须具体到不可替换：每人的 personality 至少含 1 个可观察的行为习惯或自相矛盾之处；appearance_signature 必须与其身份/处境/经历绑定（换个角色就不成立）；speech_style 必须给出可直接辨认的口头禅、句长或称呼习惯。
${cast ? `\n【用户指定人物（必须严格采用，不得改名或增删）】${cast}` : ''}`;
}

/**
 * 摘要提示词：同时产出标题与摘要。
 * 标题挤在同一次调用里，避免为了 8 个字再付一次模型费用。
 */
export function buildSummaryPrompt(chapterText: string): string {
  return [
    '请为以下小说章节输出两行内容，不要任何额外解释、不要编号：',
    '第一行：章节标题（8-14 字，不含"第N章"，具体、有画面感、带一点悬念）',
    '第二行起：150-250 字客观摘要，概括关键事件与剧情进展、记录出场人物状态变化、记录伏笔线索，客观描述不评价不抒情。',
    `【章节正文】\n${chapterText}`,
  ].join('\n');
}

/** 选区局部重写：只改选中段落，保持上下文衔接。 */
export function buildLocalRewritePrompt(args: {
  bookTitle: string;
  chapterIndex: number;
  before: string;
  selection: string;
  after: string;
  instruction: string;
  targetWords: { min: number; max: number };
}): string {
  const { bookTitle, chapterIndex, before, selection, after, instruction, targetWords } = args;
  return [
    `你在修改《${bookTitle}》第${chapterIndex}章中被选中的段落。只输出改写后的段落本身，不要解释、不要输出上下文。`,
    `【修改要求】${instruction || '提升画面感与节奏，保持人物语气一致'}`,
    `【前文】${before.slice(-300) || '（无）'}`,
    `【待改写段落】${selection}`,
    `【后文】${after.slice(0, 300) || '（无）'}`,
    `【约束】字数 ${targetWords.min}-${targetWords.max}；第三人称；不得引入新人物与新设定；衔接前后文。`,
  ].join('\n\n');
}
