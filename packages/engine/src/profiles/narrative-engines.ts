import type { NarrativeEngineDefinition } from './types';

export const NARRATIVE_ENGINE_VERSION = '1.0.0';

export const NARRATIVE_ENGINES: readonly NarrativeEngineDefinition[] = [
  {
    id: 'mystery',
    label: '真相探索',
    primaryDrive: '读者想知道真相是什么',
    readerExpectations: ['线索公平', '因果可回溯', '反转有伏笔'],
    conflictSources: ['信息差', '证据冲突', '人物隐瞒', '调查阻力'],
    rewardMechanisms: ['线索连接', '推理验证', '认知反转'],
    progressionRules: ['每条重要线索必须有来源', '反转前必须有可回溯依据', '不隐瞒角色理应知道的信息'],
    endingHint: '新线索、关键证据、推理漏洞或认知反转',
  },
  {
    id: 'romance',
    label: '情感关系',
    primaryDrive: '读者想知道两个人的关系如何发展',
    readerExpectations: ['关系推进', '情绪回应', '互动细节'],
    conflictSources: ['关系阶段错位', '性格与边界', '现实立场', '未说出口的心意'],
    rewardMechanisms: ['关系确认', '被看见', '信任建立', '情绪回收'],
    progressionRules: ['每章关系或认知有变化', '情绪必须有行为支撑', '重要节点需铺垫'],
    endingHint: '关系变化、情绪停顿、未完成对话或人物决定',
  },
  {
    id: 'revenge',
    label: '复仇行动',
    primaryDrive: '读者期待主角如何反击与清算',
    readerExpectations: ['目标明确', '反击有策略', '阶段回报'],
    conflictSources: ['旧伤害', '对手网络', '法律与情感代价', '资源差距'],
    rewardMechanisms: ['对手受挫', '尊严回收', '阶段清算', '目标推进'],
    progressionRules: ['反击必须有策略和后果', '避免无脑碾压', '阶段性目标逐层升级'],
    endingHint: '反击结果、对手反应、代价显现或新目标',
  },
  {
    id: 'growth',
    label: '人物成长',
    primaryDrive: '读者期待人物突破限制',
    readerExpectations: ['目标清晰', '成长有过程', '突破有代价'],
    conflictSources: ['能力不足', '资源匮乏', '规则限制', '更强对手'],
    rewardMechanisms: ['能力提升', '目标达成', '认可与地位', '关键胜利'],
    progressionRules: ['成长必须经过尝试与代价', '避免机械升级', '每次突破改变处境'],
    endingHint: '成长反馈、新挑战或目标变化',
  },
  {
    id: 'survival',
    label: '生存竞争',
    primaryDrive: '读者关心人物如何活下去',
    readerExpectations: ['资源约束', '危险升级', '团队关系'],
    conflictSources: ['资源短缺', '环境威胁', '竞争者', '秩序崩坏'],
    rewardMechanisms: ['危机解除', '资源获取', '团队信任', '规则认知'],
    progressionRules: ['困难必须消耗资源或关系', '不能凭空解决危机', '每章改变生存条件'],
    endingHint: '资源变化、新威胁、团队决定或规则揭示',
  },
  {
    id: 'career',
    label: '职业发展',
    primaryDrive: '读者期待人物解决现实职业问题',
    readerExpectations: ['现实逻辑', '专业细节服务冲突', '选择有后果'],
    conflictSources: ['利益冲突', '组织规则', '能力与资源', '立场差异'],
    rewardMechanisms: ['问题解决', '能力认可', '关系与资源变化', '阶段成果'],
    progressionRules: ['行动受现实条件限制', '避免主角无条件解决一切', '每个结果带来新条件'],
    endingHint: '决策结果、利益变化、工作困境或关系变化',
  },
  {
    id: 'power',
    label: '力量成长',
    primaryDrive: '读者期待能力进阶与局势掌控',
    readerExpectations: ['体系自洽', '力量有代价', '势力关系变化'],
    conflictSources: ['资源竞争', '势力冲突', '境界/能力差距', '规则代价'],
    rewardMechanisms: ['能力突破', '资源掌控', '势力地位', '关键胜利'],
    progressionRules: ['力量提升必须付出代价', '战斗体现策略与差异', '胜利改变势力格局'],
    endingHint: '实力变化、势力冲突、目标达成或新挑战',
  },
];

export function findNarrativeEngine(id: string | null | undefined): NarrativeEngineDefinition | undefined {
  return NARRATIVE_ENGINES.find((engine) => engine.id === id);
}

export function narrativeEngineOrDefault(id: string | null | undefined): NarrativeEngineDefinition {
  return findNarrativeEngine(id) ?? NARRATIVE_ENGINES[0];
}
