/**
 * 提示词 golden 快照的固定输入。
 *
 * 存在的意义：P0 把提示词的固定文本块改成"可覆盖"结构，任何一处字符变化都可能
 * 悄悄改变生成结果。这里用完全确定的输入（无随机、无时间、无环境依赖）把四条
 * 提示词钉成基线——**零覆盖时必须逐字一致**，这是整个改造的安全不变量 S1。
 *
 * 改动提示词时：先看快照测试失败的内容是不是你想要的，再更新 fixtures 里的 .txt。
 */
import { DEFAULT_REVIEW_ROLE, DEFAULT_REVIEW_STRUCT } from './constants';

export const CANON_CASE = {
  topic: '大学校园里觉醒济世积分系统：只有真实帮助他人才能获得积分，单类奖励上限三次，透支必须付出不可逆的代价',
  genre: '都市校园·系统流',
  platform: 'fanqie',
  coreSetting: '现代都市重点大学校园，无超自然力量；系统仅主角可见，能力有明确代价。',
  totalChapters: 60,
  volumeSize: 5,
  wordsPerChapter: 2200,
  orientation: '沉默冲突：矛盾主要靠行动与留白推进，人物很少把动机说出口',
  cast: '陈默（主角，男，19 岁）/ 温柚（配角，女，19 岁）',
} as const;

export const CHAPTER_CASE = {
  bookTitle: '济世积分',
  chapterIndex: 5,
  chapterTask: '在公告栏拆穿兼职广告的收费套路，与钱四海第一次正面交锋',
  volumeTheme: '从一次兼职骗局切入，建立主角的行动准则',
  canonText: '{"overall_goal":"查清校园兼职渠道背后的产业链","invariant_rules":["能力的代价必须写清","同名实体全书唯一"]}',
  castText: '[{"id":"C01","role":"主角","name":"陈默","personality":"嘴硬心软"}]',
  prevSummaries: 'ch4：陈默拿到被反复涂改的账本，确认培训费实为保证金。',
  outlineText: '本卷主题：从一次兼职骗局切入\n本章任务：在公告栏拆穿兼职广告的收费套路',
  redlineText: '- 能力的代价必须写清\n- 同一实体全书只有一个名字',
  ledgerText: '真实助人后按困境难度结算；一次性效果，单类终生三次；透支会扣除记忆或健康',
  targetWords: { min: 1800, max: 2800 },
  platformBlock: '【平台·番茄男频】前 100 字必须有冲突或异常；对话占比 ≥20%；章末自然收束，关键节点可留轻钩子；禁环境铺陈开场。',
  styleBlock: '【风格基准】\n- 短句为主、动作与对话驱动、白描',
} as const;

export const BLUEPRINT_CASE = {
  bookTitle: '济世积分',
  volumeIndex: 1,
  startChapter: 1,
  endChapter: 5,
  chapterCount: 5,
  mainLineGoal: '查清校园兼职渠道背后的产业链',
  stageText: '[{"volume_range":[1,5],"stage_goal":"从一次兼职骗局切入，建立主角的行动准则"}]',
  ledgerText: '真实助人后按困境难度结算',
} as const;

export const REVIEW_CASE = {
  chapterIndex: 5,
  chapterTitle: '第5章 公告栏前',
  content: '陈默把传单对折两次，塞进外套口袋。他没有立刻回宿舍，而是绕到公告栏前又看了一遍那张纸。',
  wordCount: 47,
  chapterTask: '在公告栏拆穿兼职广告的收费套路',
  volumeTheme: '从一次兼职骗局切入，建立主角的行动准则',
  volDoneEvents: 'ch4：拿到被反复涂改的账本',
  outlineText: '本卷主题：从一次兼职骗局切入\n本章任务：拆穿收费套路',
  canonText: '{"overall_goal":"查清校园兼职渠道背后的产业链"}',
  castText: '[{"id":"C01","role":"主角","name":"陈默"}]',
  prevSummaries: 'ch4：确认培训费实为保证金。',
  redlineText: '- 能力的代价必须写清',
} as const;

/** 审稿提示词的完整输入：审稿人身份与输出结构取真实常量（占位字段在 case 里省略） */
export function reviewCaseInput(): Record<string, unknown> & typeof REVIEW_CASE {
  return { ...REVIEW_CASE, roleText: DEFAULT_REVIEW_ROLE, structText: DEFAULT_REVIEW_STRUCT };
}

export const SUMMARY_CASE = '陈默把传单对折两次，塞进外套口袋。他没有立刻回宿舍，而是绕到公告栏前又看了一遍那张纸。';

export const LOCAL_REWRITE_CASE = {
  bookTitle: '济世积分',
  chapterIndex: 5,
  before: '他把手机塞回兜里。',
  selection: '陈默看着那张传单，心里有些不安。',
  after: '雨点开始敲窗。',
  instruction: '更有画面感',
  targetWords: { min: 1800, max: 2800 },
} as const;