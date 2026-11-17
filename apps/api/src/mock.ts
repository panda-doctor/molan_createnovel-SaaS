/**
 * 演示模式（未绑定 API Key 时使用），产出结构合法的假数据，便于本地体验完整交互。
 * 生产环境必须走真实 DeepSeek 调用；UI 会显示"演示模式"标记。
 */
import { applyCast, defaultCast, mockCast, villainProfile, type MockCast } from './mock-cast';
import { genreProfileFor } from '@novel/engine';

const NARRATION = [
  '走廊尽头的窗户开着，风把公告栏上的纸吹得翻卷。',
  '陈默停在门口，先看了一眼墙上的时钟，七点四十二分。',
  '自习区只剩两盏灯，长桌上摊着一本翻到一半的账本。',
  '温柚坐在最里面，背对着门，肩线绷得很紧。',
  '她手边放着一杯凉透的豆浆，杯壁凝着水珠。',
  '陈默把书包放在椅子上，没有立刻坐下。',
  '纸上写着三行数字，最后一行被反复描过，墨色发黑。',
  '那种笔迹画画停停，像是在算一笔算不清的账。',
  '窗外的操场空了，篮球架下积着一层薄薄的雨水。',
  '他拉开对面的椅子，木头腿在地面上刮出一声轻响。',
  '温柚这才抬头，眼底泛红，语气却稳。',
  '陈默没有接话，视线落到她手腕的平安结上。',
  '结是新编的，线头还没收干净。',
  '他把账本转过来，指尖点在其中一行。',
  '走廊传来脚步声，停在门口，又慢慢走远。',
  '陈默侧耳听了几秒，确认那人不曾离开这层楼。',
  '自习区的灯忽明忽暗，电流声细而长。',
  '他把账本合上，推到温柚面前。',
  '桌角的手机震动，屏幕上跳出一条陌生号码的短信。',
  '短信只有一行字：明天中午，旧实验楼见。',
  '陈默看完，把手机扣在桌面上，沉默了很久。',
  '雨点开始敲窗，先是零星几声，随后连成一片。',
  '他起身关窗，回头时，温柚已经把那本账本收进包里。',
  '楼道的应急灯亮着，绿色的光落在台阶边缘。',
  '值班室的收音机在放天气预报，声音压得很低。',
  '陈默沿着楼梯往下走，鞋底踩过一滩未干的水迹。',
  '门外停着一辆旧面包车，车身上印着人力公司的字样。',
  '司机没有下车，只把车窗降下一半，打量着他。',
  '陈默记住了车牌的最后三位，转身走向宿舍区。',
  '宿舍楼下堆着几只纸箱，收件人的名字被人撕掉。',
  '他弯腰看了一眼箱侧的胶带，是新的，边角还翘着。',
  '室友周启明抱着脸盆从水房出来，问他怎么这么晚。',
  '陈默说去图书馆还书，语气平常。',
  '周启明没有多问，只把一张传单塞到他手里。',
  '传单印着兼职招聘，日结八十，先交培训费。',
  '陈默把传单对折两次，塞进外套口袋。',
  '第二天上午，辅导员在班群里发了一条通知。',
  '通知说近期有人以实习名义收取费用，请同学注意。',
  '群里安静了几秒，随后冒出一串省略号。',
  '陈默盯着那条通知，手指在桌面上敲了两下。',
  '他打开系统面板，积分余额停在一个尴尬的数字上。',
  '面板上的两行小字写着技能剩余次数与冷却时间。',
  '陈默没有急着兑换，先把手机里的照片存进相册。',
  '照片上是那张传单、车牌与账本的最后一页。',
  '他给温柚发消息，让她中午不要单独去旧实验楼。',
  '消息发出去，很快显示已读，却没有回复。',
  '课间铃响，走廊里挤满了人，声音像潮水。',
  '陈默逆着人流往外走，肩膀被人撞了一下。',
  '撞他的人说了句抱歉，脚步没停，帽檐压得很低。',
  '陈默回头，只看见一个消失在楼梯口的背影。',
  '他摸到外套口袋里多了一张折叠的纸条。',
  '纸条上只有四个字：别多管闲事。',
];

const DIALOGUE = [
  '“你等很久了？”他问。',
  '“还好。”温柚没有回头，笔尖在纸上停了一下。',
  '“他今天又来了。”她说，“在楼下站了半个小时。”',
  '“这笔钱不是学费。”他说，“是保证金。”',
  '“明天去后勤处，把收据要回来。”他说，“剩下的我来想办法。”',
  '“你确定要管？”周启明压低声音，“上次管闲事的人已经转学了。”',
  '“总得有人管。”陈默说。',
  '“我只是想拿回我哥的押金。”温柚说，“他们说不交钱就不退。”',
  '“合同带了吗？”陈默问。',
  '“带了。”她从包里抽出一叠纸，“最后一页没有盖章。”',
  '“没盖章的合同，他们不会认。”陈默翻了两页，“但收据他们赖不掉。”',
  '“如果他们不认呢？”',
  '“那就让更多人看见。”',
  '“你别乱来。”温柚抬头看他，“他们认识学校里的人。”',
  '“我知道。”陈默把纸叠好，“所以才要留证据。”',
  '“你打算怎么做？”',
  '“先去后勤处。”他说，“再去一趟派出所。”',
  '“会有用吗？”',
  '“不知道。”陈默说，“但不做一定没用。”',
  '“谢谢你。”温柚的声音很轻。',
  '“先别谢。”他说，“事情办完再说。”',
];

function chunkSentences(sentences: string[], perParagraph: number): string[] {
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += perParagraph) {
    paragraphs.push(sentences.slice(i, i + perParagraph).join(''));
  }
  return paragraphs;
}

/** 生成 2000 字以上的演示章节正文（第三人称、无违禁词，不含标题行）。
 * cast 用于把语料里写死的人名换成这本书的人物；省略时保持语料原样。
 */
export function composeChapter(
  chapterIndex: number, cast: MockCast = defaultCast(), genre = '',
): string {
  const profile = genreProfileFor(genre, '');
  // 现实/幻想向不出现系统面板句；未传 genre 时保持旧输出，兼容 seed/测试
  const allowSystemPanel = !genre || profile.allowsSystemUI;
  const narration = allowSystemPanel
    ? NARRATION
    : NARRATION.filter((line) => !/系统面板|积分余额|技能剩余次数/.test(line));
  const offset = (chapterIndex * 7) % narration.length;
  const rotated = [...narration.slice(offset), ...narration.slice(0, offset)];
  const dialogueOffset = (chapterIndex * 3) % DIALOGUE.length;
  const dialogue = [...DIALOGUE.slice(dialogueOffset), ...DIALOGUE.slice(0, dialogueOffset)];

  const body = [...rotated];
  // 把对话交错插入叙事，形成场景感
  dialogue.forEach((line, i) => {
    const at = Math.min(body.length, 6 + i * 2);
    body.splice(at, 0, line);
  });

  const paragraphs = chunkSentences(body, 3);
  let text = paragraphs.join('\n\n');

  // 保证达到 QC 下限（1800 字）：不足时按段落循环补足
  let guard = 0;
  while (text.replace(/\s/g, '').length < 2100 && guard < 20) {
    const extra = paragraphs[guard % paragraphs.length];
    text = `${text}\n\n${extra}`;
    guard += 1;
  }
  return applyCast(text, cast);
}

export function mockCanon(topic: string, genre = '') {
  const cast = mockCast(topic);
  const profile = genreProfileFor(genre, topic);
  const canon: Record<string, any> = {
    worldview: {
      era_and_region: { era: '当代', region: '江海市大学城', society: '普通工薪与校园阶层并存', atmosphere: '日常之下暗流涌动' },
      core_rules: [
        { rule: '能力只在真实帮助他人时结算，演戏与功利刷取无效', applicable_to: '主角', irreversible: true },
        { rule: '每一次越界使用都要付出不可逆的代价', applicable_to: '全体', irreversible: true },
      ],
      power_system: {
        acquire: '真实助人后按困境难度结算',
        redeem: '一次性效果，单类终生三次',
        cost: '透支会扣除记忆或健康',
        bottom_line: '不得用于学业作弊与伤害他人',
      },
      scenes: [
        { id: 'S01', name: '江海大学图书馆', appearance: '旧楼三层，长桌与铁窗', function: '信息交换与对峙', hidden_info: '值班记录曾被涂改' },
        { id: 'S02', name: '旧实验楼', appearance: '停用多年，走廊堆着废弃器材', function: '卷末对峙', hidden_info: '地下室仍通电' },
      ],
      social_networks: [
        { org: '校学生会', stance: '表面中立', power: '掌握评优与活动资源' },
        { org: cast.villain.org, stance: '敌对', power: '校外兼职与借贷渠道' },
      ],
      tone: { narrative: '冷静克制', pacing: '快节奏强冲突', suspense_style: '压迫—反打—留钩' },
    },
    protagonist_team: [
      {
        id: 'C01', role: '主角', ...cast.hero,
      },
      {
        id: 'C02', role: '配角', ...cast.partner,
      },
    ],
    antagonist_profiles: [
      {
        id: 'C90', role: '反派', ...villainProfile(cast.villain),
      },
    ],
    main_line: {
      overall_goal: `围绕「${topic}」逐层揭开校园灰色产业链`,
      stages: [
        { volume_range: [1, 5], stage_goal: '从一次兼职骗局切入，建立主角的行动准则' },
        { volume_range: [6, 20], stage_goal: '对抗升级到组织层面，代价开始显现' },
      ],
    },
    invariant_rules: [
      '能力只在真实助人后结算，禁止凭空获得',
      '单类奖励终生最多三次，用尽即永久失效',
      '透支代价不可逆，无法用任何方式赎回',
      '系统存在不得被任何人类角色知晓或暗示',
    ],
    behavior_principles: [
      '不主动寻找苦难刷取回报',
      '遇到不公先留证据，再动手',
      '能自己承担的成本不转嫁给别人',
    ],
  };

  const worldview = canon.worldview as Record<string, unknown>;
  if (profile.engine === 'realistic') {
    // 演示模式也不能给现实向故事硬塞系统/金手指
    delete worldview.power_system;
    worldview.core_rules = [
      { rule: '所有事件遵循现实因果，没有超自然力量', applicable_to: '全体', irreversible: true },
      { rule: '冲突来自人物关系、职业、时代与家庭压力', applicable_to: '全体', irreversible: true },
    ];
    canon.invariant_rules = [
      '本作没有系统、面板、金手指、异能、修仙或超能力',
      '所有伤害与解决都必须符合现实逻辑',
      '角色行为必须受身份、年龄与现实资源约束',
      '绝不出现系统提示音、任务、积分、兑换或签到',
    ];
    canon.main_line.overall_goal = `围绕「${topic}」展开一段现实向故事`;
  } else if (profile.engine === 'speculative') {
    worldview.power_system = {
      acquire: '通过长期训练/修炼积累力量，不靠游戏化任务',
      redeem: '按境界与条件使用，越级要付出代价',
      cost: '透支会造成反噬或不可逆损伤',
      bottom_line: '不得滥杀、操控他人或掠夺无辜',
    };
    canon.invariant_rules = [
      '力量来自长期积累，不出现游戏面板、任务、积分或签到',
      '越级使用力量必须付出代价',
      '任何伤害都必须符合世界规则与人物处境',
      '主角不得无代价获得力量',
    ];
  }
  return canon;
}

export function mockBlueprint(volumeIndex: number, start: number, count: number) {
  const chapters: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) {
    const n = start + i;
    chapters[String(n)] = i === 0
      ? '以一次异常事件切入，主角发现新的线索'
      : i === count - 1
        ? '本卷最高冲突爆发，留下下一卷的悬念'
        : `推进第${i}个调查节点，代价与阻力同步上升`;
  }
  return { title: `第${volumeIndex}卷 暗流`, theme: '从个人困境走向组织对抗', chapters, volume_cliffhanger: '关键证人突然失联' };
}

/**
 * 演示模式的卷级概要（确定性，无随机）：形态与真实模型的 JSON 输出一致——
 * 一段散文概要 + 本卷发生变化的人物状态，让无 Key 时也能跑通结构化链路。
 */
export function mockVolumeSummary(
  volumeIndex: number,
  chapters: Array<{ chapter_index: number; summary: string }>,
  names: string[] = [],
): string {
  const parts: string[] = [];
  let used = 0;
  for (const row of chapters) {
    const first = (row.summary ?? '').split(/[。；\n]/)[0]?.trim() ?? '';
    if (!first) continue;
    const piece = `第${row.chapter_index}章${first}`;
    if (used + piece.length > 260) break;
    parts.push(piece);
    used += piece.length;
  }
  const body = parts.join('；') || '本卷按主线推进';
  const states = names.slice(0, 2).map((name, index) => ({
    id: `C0${index + 1}`,
    name,
    status: `第${volumeIndex}卷结束时仍在校内，处境比开局更紧张`,
    knows: `已确认第${volumeIndex}卷的关键线索，但未掌握幕后指使者`,
    relations: index === 0 ? '与同伴建立了互信，与对手结怨' : '与主角的配合更默契',
    goals: '查清产业链上游，同时避免暴露自己',
  }));
  return JSON.stringify({
    volume_summary: `第${volumeIndex}卷概要：${body}。主要人物的关系与处境在本卷内发生变化，仍有伏笔未回收。`,
    character_states: states,
  });
}

export function mockReview() {
  return {
    verdict: 'pass',
    dimensions: { 文笔: 8, 代入感: 8, 开篇: 8, 节奏: 8, 连贯性: 8, AI痕迹: 9, 场景冗余: 7 },
    issues: [
      { severity: 'P2', location: '第 6 段', problem: '环境描写略多', suggestion: '可压缩一句，把信息让给动作' },
    ],
    overall: '结构完整，冲突推进清晰，可交付人工精修。',
  };
}

const MOCK_TITLES = ['旧实验楼', '未盖章的合同', '楼下的面包车', '别多管闲事', '失联的证人'];

export function mockSummary(text: string, chapterIndex = 1, cast: MockCast = defaultCast()): string {
  const compact = text.replace(/\s/g, '');
  const title = MOCK_TITLES[chapterIndex % MOCK_TITLES.length];
  return applyCast(`${title}\n本章围绕一次兼职骗局展开：陈默在自习区拿到被反复涂改的账本，确认所谓培训费实为保证金；温柚提供了未盖章的合同与收据线索。两人约定次日去后勤处取证，却在楼道与宿舍区连续遭遇跟踪与警告。章末出现匿名纸条与旧实验楼的约定，危机由个人纠纷升级为有组织的施压。人物状态：陈默决定介入并开始留证；温柚从独自硬扛转为有限度求助。伏笔：未盖章合同、私人收款账户、旧实验楼地下室。全章约 ${compact.length} 字。`, cast);
}
