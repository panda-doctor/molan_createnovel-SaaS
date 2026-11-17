/**
 * 文风预设：按书选择注入正文提示词的【风格基准】块。
 *
 * 背景：原先每本书都注入同一份 DEFAULT_STYLE_BLOCK，导致所有书的文风趋同。
 * constants.ts 的注释里早就写了「产品化成风格预设后可被用户覆盖」，这里把它落地。
 *
 * 硬质量门不受影响：AI 套话 ≤3、禁意象 0、引号外"我" 0、字数 1800-2800 由
 * qc.ts#runQc 独立扫描生成结果，不依赖本文件。因此每个预设都必须写明用词红线，
 * 否则只是白白多跑几轮重写（style.test.ts 会强制检查这一点）。
 */
import { DEFAULT_STYLE_BLOCK } from './constants';

export interface StylePreset {
  id: string;
  label: string;
  hint: string;
  /** 完整的【风格基准】块文本 */
  block: string;
}

/** 每个预设都要写明的两条用词红线（与 qc.ts 的硬门一致，用于减少重写轮次）。 */
const REDLINES = [
  '- 用词硬红线：AI 套话词（仿佛/微微/缓缓/嘴角/眼眸/一丝/一抹/轻轻/低语/呢喃/下意识/不由自主）全章合计 ≤3',
  '- 引号外禁止出现第一人称"我"（心理与短信内容必须加引号或第三人称转述）',
].join('\n');

export const STYLE_PRESETS: StylePreset[] = [
  {
    id: 'default',
    label: '沉稳白描',
    hint: '短句、动作与对话驱动，结尾自然收住（默认）',
    // 与历史行为逐字一致：存量书不选任何预设时输出完全相同
    block: DEFAULT_STYLE_BLOCK,
  },
  {
    id: 'punchy',
    label: '高张力爽文',
    hint: '冲突前置、交锋密集，每章至少一次反打',
    block: `【风格基准·高张力爽文】
- 冲突前置：每章开头 200 字内必须进入对抗或强情绪场面，禁止先铺环境
- 节奏：短句为主，段落 40-90 字；对话占比高，交锋回合密集
- 爽点结构：受压 → 反打 → 回收，每章至少一次明确的翻盘或打脸
${REDLINES}
- 比喻（像/如同/仿佛引出）全章 ≤3 处
- 结尾用具体动作或结果收住；只有关键节点才留轻钩子，禁止每章硬钩子`,
  },
  {
    id: 'tender',
    label: '细腻情感',
    hint: '写"表面说的"与"心里想的"之间的落差，冲突更克制',
    block: `【风格基准·细腻情感】
- 情绪层次优先：写清人物表面说的与心里想的之间的落差
- 节奏：句子可略长，段落 60-120 字；允许 1 处不超过 120 字的内心戏（第三人称）
- 冲突克制：以误解、沉默、错过来推进，避免大喊大叫式对抗
${REDLINES}
- 比喻（像/如同/仿佛引出）全章 ≤3 处
- 结尾落在具体动作或情绪余韵上；不强行抛疑问`,
  },
  {
    id: 'brisk',
    label: '轻快日常',
    hint: '生活细节与对话为主，压强低但每章仍推进线索',
    block: `【风格基准·轻快日常】
- 生活质感优先：用具体的生活细节、物件与对话推进，减少强冲突场景
- 节奏：对话为主，段落 40-100 字；允许人物之间的调侃与玩笑
- 低压不等于无推进：每章至少要推进一条线索或一处人物关系变化
${REDLINES}
- 比喻（像/如同/仿佛引出）全章 ≤3 处
- 结尾用日常动作或物件收住，不做总结、不硬留悬念`,
  },
];

export const DEFAULT_STYLE_PRESET_ID = 'default';

const BY_ID = new Map(STYLE_PRESETS.map((preset) => [preset.id, preset]));

export function stylePreset(id?: string | null): StylePreset {
  return BY_ID.get(String(id ?? '')) ?? BY_ID.get(DEFAULT_STYLE_PRESET_ID)!;
}

/** 未知/空的预设 id 一律回落到默认块，避免历史书或脏数据导致提示词缺段。 */
export function resolveStyleBlock(id?: string | null): string {
  return stylePreset(id).block;
}

export function stylePresetIds(): string[] {
  return STYLE_PRESETS.map((preset) => preset.id);
}