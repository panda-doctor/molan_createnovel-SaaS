/**
 * 演示模式的人物变体。
 *
 * 背景：mock 的叙事/对白语料里写死了「陈默/温柚/周启明/钱四海」，导致两个问题：
 *   1. 每本演示书的人物完全相同（用户会误以为产品只会生成同一套人）；
 *   2. 作者在演示模式下改了人名，生成出来的正文仍然写「陈默」——人物对不上。
 *
 * 现在：人名一律从**这本书的 canon** 派生（castFromCanon），canon 缺失时才回落到
 * 按 topic 确定性抽取的池子（mockCast）。同一 topic 每次得到同一组人，不同 topic 不同。
 * 剧情骨架（江海大学 / 兼职骗局 / 旧实验楼）保持不变。
 */
import { orderCast } from '@novel/engine';

export interface MockTraits {
  personality: string;
  speech_style: string;
  deep_motivation: string;
  appearance_signature: string;
  growth_arc: string[];
}

export interface MockVillain extends MockTraits {
  name: string;
  /** 势力名，用于世界观里的 social_networks */
  org: string;
  motivation_table: { 想要: string; 害怕: string; 软肋: string };
  mask_identity: string;
  vulnerability: string;
}

export interface MockCast {
  hero: MockTraits & { name: string };
  partner: MockTraits & { name: string };
  roommate: string;
  villain: MockVillain;
}

const HEROES: Array<MockTraits & { name: string }> = [
  {
    name: '陈默', personality: '平凡、嘴硬心软、遇事果断', speech_style: '短句，少解释，偶尔贫嘴',
    deep_motivation: '守住身边的人', appearance_signature: '左手食指有一道旧伤',
    growth_arc: ['被动卷入', '主动承担', '学会取舍'],
  },
  {
    name: '林昭', personality: '认死理、爱较真、心软却嘴硬', speech_style: '习惯用反问句，语速偏快',
    deep_motivation: '证明自己不是旁观者', appearance_signature: '书包侧袋永远插着一支旧钢笔',
    growth_arc: ['急于证明', '学会等待', '承担后果'],
  },
  {
    name: '周牧', personality: '沉默、观察力强、怕麻烦却管不住手', speech_style: '很少主动开口，答话只给结论',
    deep_motivation: '弥补一次没能出手的旧事', appearance_signature: '右手腕缠着褪色的运动护腕',
    growth_arc: ['袖手旁观', '被动介入', '主动选择'],
  },
  {
    name: '沈让', personality: '温和有礼、底线极硬、记仇', speech_style: '用敬语说狠话，从不提高音量',
    deep_motivation: '把被抹掉的东西一件件找回来', appearance_signature: '常年穿一件洗得发白的旧校服外套',
    growth_arc: ['委曲求全', '划清界限', '正面清算'],
  },
  {
    name: '江叙', personality: '跳脱、嘴碎、关键时刻异常可靠', speech_style: '爱用比喻与自嘲，句子偏长',
    deep_motivation: '不想再让妹妹替自己承担', appearance_signature: '校牌背面贴着一张磨花的贴纸',
    growth_arc: ['逃避责任', '被迫扛事', '学会收敛'],
  },
  {
    name: '顾迟', personality: '拧、孤僻、对弱者没有抵抗力', speech_style: '回答常只有一个字，急了才成句',
    deep_motivation: '查清父亲当年被开除的真相', appearance_signature: '右手小指缺了半截指甲',
    growth_arc: ['拒绝靠近', '有限合作', '交付信任'],
  },
];

const PARTNERS: Array<MockTraits & { name: string }> = [
  {
    name: '温柚', personality: '隐忍、清醒、护短', speech_style: '语速慢，句子短',
    deep_motivation: '替家人还清一笔不该存在的债', appearance_signature: '手腕常年戴着手编平安结',
    growth_arc: ['独自硬扛', '学会求助', '并肩而立'],
  },
  {
    name: '苏晚', personality: '要强、细致、不肯欠人情', speech_style: '说话前先整理措辞，偏书面语',
    deep_motivation: '拿回被顶替的竞赛名额', appearance_signature: '镜腿总挂着一道没擦干的水痕',
    growth_arc: ['拒绝示弱', '试探结盟', '坦然求助'],
  },
  {
    name: '程雨', personality: '爽利、记性好、爱打抱不平', speech_style: '语速快、爱插话，习惯叫全名',
    deep_motivation: '替被劝退的室友讨一个说法', appearance_signature: '钥匙串上挂着七八个社团徽章',
    growth_arc: ['冲动出头', '学会取证', '谋定后动'],
  },
  {
    name: '黎青', personality: '安静、敏锐、擅长听', speech_style: '常重复对方最后三个字再回答',
    deep_motivation: '弄清哥哥失联那晚的行踪', appearance_signature: '耳机线总绕成一圈缠在手腕',
    growth_arc: ['独自查证', '开口求助', '直面真相'],
  },
  {
    name: '白露', personality: '倔、直、心口如一', speech_style: '不绕弯子，常一句话把场面说僵',
    deep_motivation: '让家里承认她选的路', appearance_signature: '总背一个洗到起球的帆布包',
    growth_arc: ['硬碰硬', '学会退让', '各让一步'],
  },
  {
    name: '许澄', personality: '周到、克制、习惯先算代价', speech_style: '先给条件再给结论',
    deep_motivation: '把父亲欠下的赔偿还完', appearance_signature: '笔记边角永远画着同一棵树',
    growth_arc: ['精算得失', '破例一次', '重排优先级'],
  },
];

const ROOMMATES = ['周启明', '刘畅', '郑斌', '高远', '孙磊', '马成'];

const VILLAINS: MockVillain[] = [
  {
    name: '钱四海', org: '四海人力',
    personality: '圆滑、精于算计、翻脸极快', speech_style: '先笑后压，喜欢把话说到一半',
    deep_motivation: '把校园兼职渠道做成稳定现金牛', appearance_signature: '手腕上一串转个不停的佛珠',
    growth_arc: ['稳坐幕后', '亲自下场', '链条崩断'],
    motivation_table: { 想要: '把校园兼职渠道做成稳定现金牛', 害怕: '账本落到警方手里', 软肋: '早年的一桩合同纠纷' },
    mask_identity: '四海人力老板、校友创业导师', vulnerability: '所有收款都走同一个私人账户',
  },
  {
    name: '孙耀祖', org: '耀祖教育',
    personality: '体面、居高临下、输不起', speech_style: '爱用"我理解"起头，随后施压',
    deep_motivation: '保住保研名额与学生会的位置', appearance_signature: '永远熨平的衬衫领口',
    growth_arc: ['居高临下', '被抓住把柄', '公开失势'],
    motivation_table: { 想要: '保住保研名额与学生会的位置', 害怕: '顶替的事被翻出来', 软肋: '一次酒后失言被录了音' },
    mask_identity: '学生会副主席、创业比赛金奖得主', vulnerability: '参赛材料里有代笔痕迹',
  },
  {
    name: '赵鸿', org: '鸿途就业',
    personality: '热络、擅长画饼、从不留字据', speech_style: '满口行业黑话，习惯把责任推给流程',
    deep_motivation: '把社团变成稳定的招人渠道', appearance_signature: '胸前挂着一张磨损的企业工牌',
    growth_arc: ['左右逢源', '被切断渠道', '反咬同伙'],
    motivation_table: { 想要: '把社团变成稳定的招人渠道', 害怕: '上游渠道断供', 软肋: '经手的合同没有一份盖章' },
    mask_identity: '就业社团负责人、企业校园大使', vulnerability: '抽成记录存在私人云盘里',
  },
  {
    name: '吴德胜', org: '德胜培训',
    personality: '急躁、赌性重、越缺钱越强硬', speech_style: '三句话不离费用与期限',
    deep_motivation: '用培训费补上赌债的窟窿', appearance_signature: '西装袖口磨出了毛边',
    growth_arc: ['强撑门面', '被家长围堵', '彻底破产'],
    motivation_table: { 想要: '用培训费补上赌债的窟窿', 害怕: '被家长联名举报', 软肋: '名下公司其实是空壳' },
    mask_identity: '职业培训中心校长', vulnerability: '营业执照地址与实际不符',
  },
  {
    name: '曹金水', org: '金水后勤服务部',
    personality: '油滑、欺软怕硬、贪小便宜', speech_style: '打官腔，反复强调"按规定"',
    deep_motivation: '垄断校内所有兼职信息', appearance_signature: '腰间挂一大串钥匙',
    growth_arc: ['吃拿卡要', '被举报核查', '供出上线'],
    motivation_table: { 想要: '垄断校内所有兼职信息', 害怕: '学生自己组织起来', 软肋: '私下给过个别学生好处' },
    mask_identity: '后勤处临时聘用人员', vulnerability: '值班记录被他自己改过',
  },
  {
    name: '马天保', org: '天保劳务',
    personality: '粗、直接、护短却也下得去手', speech_style: '话里夹着口头禅"兄弟"',
    deep_motivation: '把中介费抽成提到三成', appearance_signature: '脖子上一条褪色的红绳',
    growth_arc: ['强压抽成', '被截图反制', '主动收手'],
    motivation_table: { 想要: '把中介费抽成提到三成', 害怕: '被人拿到转账截图', 软肋: '妹妹就在这所学校读书' },
    mask_identity: '校外劳务中介、本校校友', vulnerability: '收款账户是个人账户',
  },
];

/** 语料里写死的四个名字：applyCast 按它做单遍替换。 */
const CORPUS_NAMES = { hero: '陈默', partner: '温柚', roommate: '周启明', villain: '钱四海' } as const;

/** 用 topic 做稳定哈希（FNV-1a），同一本书每次得到同一组人。 */
function hashTopic(topic: string): number {
  let value = 2166136261;
  for (let index = 0; index < topic.length; index += 1) {
    value ^= topic.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return Math.abs(value);
}

export function mockCast(topic: string): MockCast {
  const seed = hashTopic(topic || 'molan');
  return {
    hero: HEROES[seed % HEROES.length],
    partner: PARTNERS[Math.floor(seed / 7) % PARTNERS.length],
    roommate: ROOMMATES[Math.floor(seed / 13) % ROOMMATES.length],
    villain: VILLAINS[Math.floor(seed / 17) % VILLAINS.length],
  };
}

/** canon 里的反派结构不含 org（那是世界观 social_networks 用的），落库前剥掉。 */
export function villainProfile(villain: MockVillain): Omit<MockVillain, 'org'> {
  const { org, ...rest } = villain;
  return rest;
}

/** 语料原样输出（不替换人名）时使用的基准 cast：保证 composeChapter 的默认行为不变。 */
export function defaultCast(): MockCast {
  return {
    hero: HEROES[0],
    partner: PARTNERS[0],
    roommate: CORPUS_NAMES.roommate,
    villain: VILLAINS[0],
  };
}

/**
 * 把语料/摘要模板里的基准人名替换成当前 cast 的人名。
 * 用单遍替换而非连续 replaceAll，避免「A 换成 B、B 又换成 C」的连锁替换。
 */
export function applyCast(text: string, cast: MockCast): string {
  const map: Record<string, string> = {
    [CORPUS_NAMES.hero]: cast.hero.name,
    [CORPUS_NAMES.partner]: cast.partner.name,
    [CORPUS_NAMES.roommate]: cast.roommate,
    [CORPUS_NAMES.villain]: cast.villain.name,
  };
  return text.replace(/陈默|温柚|周启明|钱四海/g, (name) => map[name] ?? name);
}

function nameOf(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const name = (value as Record<string, unknown>).name;
  return typeof name === 'string' ? name.trim() : '';
}

/**
 * 从这本书的 canon 里取人名：演示正文必须与设定卡一致，作者手改过也要跟着变。
 * canon 缺失或没填名字时，逐项回落到 topic 池。
 */
export function castFromCanon(canon: unknown, topic: string): MockCast {
  const fallback = mockCast(topic);
  const value = (canon ?? {}) as Record<string, unknown>;
  const team = Array.isArray(value.protagonist_team)
    ? (value.protagonist_team as Array<Record<string, unknown>>)
    : [];
  const villains = Array.isArray(value.antagonist_profiles)
    ? (value.antagonist_profiles as Array<Record<string, unknown>>)
    : [];

  const ordered = orderCast(team);
  const heroName = nameOf(ordered[0]) || fallback.hero.name;
  const partnerName = nameOf(ordered[1]) || fallback.partner.name;
  const villainName = nameOf(villains[0]) || fallback.villain.name;

  return {
    hero: { ...fallback.hero, name: heroName },
    partner: { ...fallback.partner, name: partnerName },
    roommate: fallback.roommate,
    villain: { ...fallback.villain, name: villainName },
  };
}