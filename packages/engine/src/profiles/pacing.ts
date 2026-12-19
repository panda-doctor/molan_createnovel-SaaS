import type { PacingDefinition } from './types';

export const PACING_VERSION = '1.0.0';

export const PACING_PROFILES: readonly PacingDefinition[] = [
  {
    id: 'fast',
    label: '快节奏',
    hint: '快速进入冲突，减少无效铺垫',
    sceneLength: '场景短，单章 2–3 个场景；每个场景有明确目标',
    conflictFrequency: '每章至少一次明确冲突或反转',
    infoRelease: '信息推进快，关键信息尽早给出',
    relationshipSpeed: '关系变化快，靠行动和选择推动',
    chapterProgression: '开篇即进入目标/冲突 → 行动 → 反馈 → 小收束',
    endingHint: '以结果、反馈或新目标收束，避免长段抒情',
  },
  {
    id: 'slow_burn',
    label: '慢热型',
    hint: '重视关系建立、环境和人物动机',
    sceneLength: '场景较长，单章 1–2 个核心场景，允许氛围与细节',
    conflictFrequency: '低中频，冲突来自压力和选择而非连续事件',
    infoRelease: '分层释放，强调铺垫与回响',
    relationshipSpeed: '关系渐进，每章改变一个认知',
    chapterProgression: '关系/环境建立 → 细节变化 → 小选择 → 余韵',
    endingHint: '允许自然收束、情绪停顿和未完成对话',
  },
  {
    id: 'suspense_driven',
    label: '悬念驱动',
    hint: '分阶段释放信息，控制读者认知',
    sceneLength: '中等，围绕线索/证据/危险组织场景',
    conflictFrequency: '中高频，每章至少一个信息缺口或压力升级',
    infoRelease: '公平释放，关键线索必须有来源',
    relationshipSpeed: '关系随信息差变化，避免无因信任/怀疑',
    chapterProgression: '异常/线索 → 验证/误读 → 新问题 → 钩子',
    endingHint: '优先新线索、认知反转、推理缺口或危险逼近',
  },
  {
    id: 'emotional_progression',
    label: '情感递进',
    hint: '围绕关系变化组织章节',
    sceneLength: '中短场景，聚焦两人互动和情绪落点',
    conflictFrequency: '中低频，冲突服务于关系变化',
    infoRelease: '人物认知与情感信息逐步释放',
    relationshipSpeed: '每章关系推进或退后一小步，避免原地踏步',
    chapterProgression: '互动 → 情绪变化 → 关系选择 → 余韵',
    endingHint: '关系变化、情绪决定、未完成对话或日常动作',
  },
  {
    id: 'growth_driven',
    label: '成长驱动',
    hint: '强调目标、行动、阻碍与成长反馈',
    sceneLength: '中等，目标—行动—结果链条完整',
    conflictFrequency: '中高频，每章有明确障碍或成长节点',
    infoRelease: '规则与能力信息随行动逐步揭示',
    relationshipSpeed: '关系随共同目标或立场变化',
    chapterProgression: '目标 → 阻碍 → 尝试/代价 → 小突破或新问题',
    endingHint: '成长反馈、新挑战或目标变化',
  },
  {
    id: 'ensemble',
    label: '群像叙事',
    hint: '多人物线路交替推进，保持人物动机独立',
    sceneLength: '中等，单章 2–4 个视角/人物片段',
    conflictFrequency: '中频，多线冲突互相影响',
    infoRelease: '按人物视角分层释放，避免全知泄底',
    relationshipSpeed: '关系网同步变化，每条线有独立目标',
    chapterProgression: 'A 线推进 → B 线变化 → 交汇/错位 → 格局变化',
    endingHint: '以人物选择、关系变化或跨线影响收束',
  },
];

export function findPacingProfile(id: string | null | undefined): PacingDefinition | undefined {
  return PACING_PROFILES.find((pacing) => pacing.id === id);
}

export function pacingProfileOrDefault(id: string | null | undefined): PacingDefinition {
  return findPacingProfile(id) ?? PACING_PROFILES[0];
}
