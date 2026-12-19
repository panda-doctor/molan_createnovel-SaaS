import { CHARACTER_ROLES } from './cast';
import { beatPromptBlock } from './beat';
import { DEFAULT_STYLE_BLOCK, PLATFORM_BLOCKS } from './constants';
import { genreProfileFor, type GenreProfile } from './genre-profile';
import {
  DEFAULT_BLUEPRINT_REQUIREMENTS, DEFAULT_SUMMARY_SPEC,
  canonRequirementsFor, canonSkeletonFor, renderSegment, type PromptOverrides,
} from './segments';
import type { ChapterPromptInput } from './types';

/** 画像 POV → 提示词头部的人称文案（与 profiles/pov.ts 的 label 对齐） */
const POV_VIEW_LABEL: Record<string, string> = {
  first_person: '第一人称',
  third_person_limited: '第三人称限制视角',
  third_person_omniscient: '第三人称全知视角',
  multiple_pov: '多人物视角',
};

/** 单章正文提示词。等价于 novel-volume-prod.js:394-403，但书名/账本/平台块全部参数化。 */
export function buildChapterPrompt(input: ChapterPromptInput): string {
  const platform = input.platformBlock ?? PLATFORM_BLOCKS.generic;
  // 有创作画像时，语言风格/节奏/视角已由画像块承载，旧「文风预设」块不再注入：
  // 避免同一章收到两份文风指令，也消除「引号外禁止我」与第一人称画像的冲突。
  // 硬质量门（字数/AI 套话/禁意象/引号外我）仍由 qc.ts 在生成后精确扫描，不受影响。
  const style = input.writingProfileBlock ? '' : (input.styleBlock ?? DEFAULT_STYLE_BLOCK);
  const ledger = input.ledgerText
    ? `\n【金手指账本（严格一致，不得虚构结算）】${input.ledgerText}`
    : '';
  // genre 只有调用方显式传入时才加边界；不传时输出与旧版逐字一致（snapshot 兼容）
  const profile = input.genreProfile ?? (input.genre ? genreProfileFor(input.genre, input.topic) : null);
  const beatBlock = input.beat ? beatPromptBlock(input.beat) : '';
  const recentBlock = input.recentEndings?.length
    ? `【最近章节结尾（不得复用相同句式/意象/收束方式；禁止连续复写 40 字以上原文，禁止整段复制收尾场景）】\n${input.recentEndings.map((item, index) => `最近${index + 1}章尾：${item}`).join('\n')}`
    : '';
  return [
    `你是签约级网文作者，正在写《${input.bookTitle}》第${input.chapterIndex}章正文（${input.pov ? POV_VIEW_LABEL[input.pov] : '第三人称有限视角'}，只输出正文，不要标题/编号/解释）。`,
    input.chapterIndex <= 3
      ? '【黄金三章·硬性】前 100 字必须出现冲突、异常或强动作；禁止环境铺陈开场；本章必须让读者明确主角想要什么、阻力是什么。'
      : '',
    style,
    platform,
    // 有画像时题材边界已由画像块（题材策略/世界机制/冲突来源）承载，不再重复注入旧题材边界
    profile && !input.writingProfileBlock ? `【题材边界】${profile.chapterGuidance}` : '',
    input.writingProfileBlock ?? '',
    `【全书设定（精简，必须遵守）】${input.canonText}`,
    `【本章出场人物·完整档案（性格/说话方式/关系/背景必须严格贴合，不得写成类型模板）】${input.castText}`,
    // 人物当前状态只列"与初始设定的差异"，避免与 canon 段重复占预算；缺失时不留痕
    input.characterStates
      ? `【人物当前状态（仅列与初始设定的差异，以此为准）】${input.characterStates}`
      : '',
    // 跨卷长程记忆：没有卷摘要时渲染为空串，被 filter(Boolean) 去掉，输出与改造前逐字一致
    input.volumeSummaries
      ? `【已完成卷的概要（更早的剧情，禁止与之矛盾或重演）】${input.volumeSummaries}`
      : '',
    `【前文记忆（最近3章摘要，严格承接其结尾状态，禁止重演前文事件）】${input.prevSummaries || '无'}`,
    input.volumeHandoff
      ? `【上一卷交接（本章是每卷第一章，必须直接承接）】${input.volumeHandoff}`
      : '',
    `【本章细纲（按场景顺序推进，可丰富细节，禁止偏离、禁止跳场景）】${input.outlineText}`,
    `【本章任务】${input.chapterTask || '按细纲推进'}`,
    beatBlock,
    input.beat ? '' : input.endingGuidance ? `【本章结尾口径】${input.endingGuidance}` : '',
    recentBlock,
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
  /** 上一卷交接包：卷末悬念/概要/末章/人物状态 */
  previousVolumeText?: string;
  ledgerText?: string;
  /** 可覆盖的文本段（见 segments.ts） */
  overrides?: PromptOverrides;
  /** Writing Profile Engine 组装出的创作画像块；旧路径不传时提示词逐字不变 */
  writingProfileBlock?: string;
}): string {
  const { bookTitle, volumeIndex, startChapter, endChapter, chapterCount, mainLineGoal, stageText } = args;
  const sample = '{"task":"一句话核心事件","relationship_change":{"characters":["A","B"],"from":"本章开始时","to":"本章结束时"},"characters":["A","B"],"clues":["关键道具/信息"],"scenes":["场景/地点"],"conflict_level":1,"ending":{"mode":"action","note":"具体收尾动作/物件/画面"},"hook":null}';
  return [
    `你是签约级网文主编。为《${bookTitle}》第${volumeIndex}卷（ch${startChapter}-${endChapter}，共${chapterCount}章）编写卷级执行蓝图。`,
    `【全书主线】${mainLineGoal}`,
    `【本卷阶段】${stageText.slice(0, 2500)}`,
    args.writingProfileBlock ?? '',
    args.previousVolumeText
      ? `【上一卷交接（必须承接，不能另起故事）】${args.previousVolumeText}\n【开篇硬性】第${startChapter}章必须从上一卷结尾的时间、地点、人物关系和未完成动作继续；禁止重置关系、时间线或主角目标，禁止重新调查上一卷已经解决的事件。`
      : '',
    renderSegment(args.overrides?.blueprintRequirements ?? DEFAULT_BLUEPRINT_REQUIREMENTS),
    args.ledgerText ? `【金手指规则】${args.ledgerText}` : '',
    `严格只输出 JSON：{"title":"卷标题","theme":"主题一句话","chapters":{"${startChapter}":${sample}, "...":"必须覆盖 ${startChapter}-${endChapter} 每一章","${endChapter}":${sample}},"volume_cliffhanger":"卷末悬念"}`,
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
  /** 可覆盖的文本段（见 segments.ts）；不传时逐字使用代码默认值 */
  overrides?: PromptOverrides;
  /** Writing Profile Engine 组装出的创作画像块；旧路径不传时提示词逐字不变 */
  writingProfileBlock?: string;
  /** 已按 Writing Profile 计算过的题材画像；不传时按 genre/topic 走 legacy 判定 */
  genreProfile?: GenreProfile;
}): string {
  const { topic, genre, platform, coreSetting, totalChapters, volumeSize, wordsPerChapter, cast, orientation } = args;
  const profile = args.genreProfile ?? genreProfileFor(genre, topic);
  // 段文本可被覆盖；占位符由代码渲染，保证动态值不会因覆盖而丢失
  const skeleton = renderSegment(args.overrides?.canonSkeleton ?? canonSkeletonFor(profile));
  const requirements = renderSegment(args.overrides?.canonRequirements ?? canonRequirementsFor(profile), {
    totalVolumes: String(Math.ceil(totalChapters / volumeSize)),
    characterRoles: CHARACTER_ROLES.map((role) => `「${role}」`).join(''),
  });
  return `你是签约级网文世界观架构师，擅长「${genre}」题材。请基于输入设计全书不可变设定卡（canon），严格只输出一个合法 JSON 对象，不要任何解释或 markdown 代码块。

【主题】${topic}
【类型】${genre}
【目标平台】${platform}
【核心设定】${coreSetting}
【总章数】${totalChapters}
【每卷章数】${volumeSize}
【单章目标字数】${wordsPerChapter}

【题材边界】${profile.canonGuidance}${args.writingProfileBlock ? `\n\n${args.writingProfileBlock}` : ''}

${orientation ? `【本次人设取向】在满足全部硬性要求的前提下，本次生成请侧重：${orientation}` : ''}

${skeleton}

【硬性要求】
${requirements}
${cast ? `\n【用户指定人物（必须严格采用，不得改名或增删）】${cast}` : ''}`;
}

/**
 * 摘要提示词：同时产出标题与摘要。
 * 标题挤在同一次调用里，避免为了 8 个字再付一次模型费用。
 */
export function buildSummaryPrompt(chapterText: string, overrides?: PromptOverrides, writingProfileBlock?: string): string {
  return [
    renderSegment(overrides?.summarySpec ?? DEFAULT_SUMMARY_SPEC),
    ...(writingProfileBlock ? [writingProfileBlock] : []),
    `【章节正文】\n${chapterText}`,
  ].join('\n');
}

/**
 * 卷级概要提示词：把该卷各章摘要压缩成「散文概要 + 人物状态」的结构化输出。
 *
 * 为什么要结构化：状态表如果单独再调一次模型，就是同一事实两个来源（迟早漂移）+ 翻倍成本。
 * 让它在同一次调用里产出，既零额外成本，又保证概要与人物的状态描述互相一致。
 * character_states 只列**本卷实际发生变化**的人物，避免把静态设定重复抄一遍。
 */
export function buildVolumeSummaryPrompt(args: {
  bookTitle: string;
  volumeIndex: number;
  chapterSummaries: string;
  writingProfileBlock?: string;
}): string {
  const { bookTitle, volumeIndex, chapterSummaries } = args;
  return [
    `下面是《${bookTitle}》第${volumeIndex}卷各章的摘要。请输出一段卷级概要 + 本卷人物状态，供后续卷作为长程记忆使用。`,
    '卷级概要要求：1) 客观陈述，不评价不抒情；2) 写清本卷主线推进到哪一步、关键转折是什么；3) 列出仍未回收的伏笔；4) 200-300 字。',
    '人物状态要求：只列本卷**实际发生变化**的人物（没有变化的人物不要出现）；每人四个字段各自一句话，写"此刻"的状态而不是人物简介。',
    '严格只输出 JSON，不要解释或代码块：{"volume_summary":"卷级概要","character_states":[{"id":"C01","name":"姓名","status":"当前处境","knows":"此刻已知的关键信息","relations":"关系的当前状态","goals":"当前目标与阻力"}]}',
    ...(args.writingProfileBlock ? [args.writingProfileBlock] : []),
    `【第${volumeIndex}卷各章摘要】\n${chapterSummaries}`,
  ].join('\n\n');
}

/** 选区局部重写：只改选中段落，保持上下文衔接。 */
export function buildLocalRewritePrompt(args: {  bookTitle: string;
  chapterIndex: number;
  before: string;
  selection: string;
  after: string;
  instruction: string;
  targetWords: { min: number; max: number };
  writingProfileBlock?: string;
  /** 旧路径默认“第三人称”；画像为第一人称时传入“第一人称” */
  povConstraint?: string;
}): string {
  const { bookTitle, chapterIndex, before, selection, after, instruction, targetWords } = args;
  return [
    `你在修改《${bookTitle}》第${chapterIndex}章中被选中的段落。只输出改写后的段落本身，不要解释、不要输出上下文。`,
    `【修改要求】${instruction || '提升画面感与节奏，保持人物语气一致'}`,
    ...(args.writingProfileBlock ? [`【保持创作画像一致性】\n${args.writingProfileBlock}`] : []),
    `【前文】${before.slice(-300) || '（无）'}`,
    `【待改写段落】${selection}`,
    `【后文】${after.slice(0, 300) || '（无）'}`,
    `【约束】字数 ${targetWords.min}-${targetWords.max}；${args.povConstraint ?? '第三人称'}；不得引入新人物与新设定；衔接前后文。`,
  ].join('\n\n');
}
