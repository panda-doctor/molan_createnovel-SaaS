import type { PovDefinition } from './types';

export const POV_VERSION = '1.0.0';

export const POV_PROFILES: readonly PovDefinition[] = [
  {
    id: 'first_person',
    label: '第一人称',
    hint: '以“我”的感官、判断和情绪推进，强调主观体验',
    pronoun: '我',
    constraints: [
      '只写叙述者能感知、能推断的信息',
      '允许引号外第一人称“我”出现',
      '不要突然切换到其他人物内心',
      '通过观察、猜测和误判呈现信息差',
    ],
    allowFirstPerson: true,
    focalization: '叙述者本人',
  },
  {
    id: 'third_person_limited',
    label: '第三人称限制视角',
    hint: '跟随单个人物观察，控制信息披露',
    pronoun: '他/她',
    constraints: [
      '只跟随一个主要视角人物',
      '不进入其他人物内心',
      '引号外不使用第一人称“我”',
      '视角切换必须有明确章节或场景依据',
    ],
    allowFirstPerson: false,
    focalization: '单一主要人物',
  },
  {
    id: 'third_person_omniscient',
    label: '第三人称全知视角',
    hint: '可在不同人物和事件之间切换',
    pronoun: '他/她',
    constraints: [
      '允许全知叙述，但不要在同段频繁跳视角',
      '人物信息应与当前场景目的相关',
      '引号外不使用第一人称“我”',
    ],
    allowFirstPerson: false,
    focalization: '全知叙述者',
  },
  {
    id: 'multiple_pov',
    label: '多人物视角',
    hint: '群像、人物关系与多线叙事',
    pronoun: '他/她',
    constraints: [
      '每个场景固定一个视角人物',
      '视角切换需有清晰分隔和叙事目的',
      '每人只知道自己视角内的信息',
      '引号外不使用第一人称“我”',
    ],
    allowFirstPerson: false,
    focalization: '多人物分场景',
  },
];

export function findPovProfile(id: string | null | undefined): PovDefinition | undefined {
  return POV_PROFILES.find((pov) => pov.id === id);
}

export function povProfileOrDefault(id: string | null | undefined): PovDefinition {
  return findPovProfile(id) ?? POV_PROFILES[1];
}
