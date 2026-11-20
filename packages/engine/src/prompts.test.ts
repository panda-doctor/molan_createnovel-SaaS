import { describe, expect, it } from 'vitest';
import {
  buildBlueprintPrompt, buildCanonPrompt, buildChapterPrompt,
  buildSummaryPrompt, buildVolumeSummaryPrompt,
} from './prompts';
import { buildReviewPrompt } from './review';
import { DEFAULT_CANON_SKELETON, validateSegmentText } from './segments';

const base = {
  topic: '校园兼职渠道背后的产业链',
  genre: '都市校园·系统流',
  platform: 'fanqie',
  coreSetting: '积分系统，能力有代价',
  totalChapters: 20,
  volumeSize: 5,
  wordsPerChapter: 2000,
};

describe('buildCanonPrompt', () => {
  it('把题材原样写进【类型】，让模型按题材取向设计设定卡', () => {
    const prompt = buildCanonPrompt({ ...base, genre: '克苏鲁·诡秘' });
    expect(prompt).toContain('【类型】克苏鲁·诡秘');
  });

  it('主角团骨架给出两个示例，避免模型照抄成单人后触发 canon_invalid', () => {
    const prompt = buildCanonPrompt(base);
    // growth_arc 只出现在主角团示例里：历史问题是骨架只有一个示例，模型于是只给 1 人
    expect(prompt.match(/"growth_arc"/g) ?? []).toHaveLength(2);
  });

  it('硬性要求写明主角团至少 2 人', () => {
    const prompt = buildCanonPrompt(base);
    expect(prompt).toContain('protagonist_team 至少 2 人');
  });

  it('骨架示例的 role 落在固定词表内，与前端定位下拉保持一致', () => {
    const prompt = buildCanonPrompt(base);
    // 前端下拉的四个选项；出现别的写法就会在编辑器里退化成「当前值」兜底
    const roles = [...prompt.matchAll(/"role": "([^"]+)"/g)].map((match) => match[1]);
    expect(roles).toContain('主角');
    expect(roles).toContain('配角');
    for (const role of roles) expect(['主角', '配角', '反派', '路人']).toContain(role);
    expect(prompt).toContain('role 只能取「主角」「配角」「反派」「路人」之一');
  });

  it('要求人物具体到不可替换（跨书同质化的主要对策）', () => {
    const prompt = buildCanonPrompt(base);
    expect(prompt).toContain('人物必须具体到不可替换');
    // 三条都要在：性格的可观察性、外貌与身份的绑定、说话方式的可辨认性
    expect(prompt).toContain('可观察的行为习惯或自相矛盾之处');
    expect(prompt).toContain('换个角色就不成立');
    expect(prompt).toContain('口头禅、句长或称呼习惯');
  });

  it('传入人设取向时注入该段，不传时完全不加', () => {
    const withOrientation = buildCanonPrompt({ ...base, orientation: '悬疑驱动：把动机藏进信息差' });
    expect(withOrientation).toContain('【本次人设取向】');
    expect(withOrientation).toContain('悬疑驱动：把动机藏进信息差');
    expect(buildCanonPrompt(base)).not.toContain('【本次人设取向】');
  });

  it('stages 覆盖要求按总章数与每卷章数算出卷数', () => {
    const prompt = buildCanonPrompt({ ...base, totalChapters: 60, volumeSize: 20 });
    expect(prompt).toContain('必须覆盖 1 到 3 全部卷');
  });

  it('带 cast 时插入「用户指定人物」段落，不带时不留空段', () => {
    const withCast = buildCanonPrompt({ ...base, cast: '陈默（主角）/ 温柚（女主）' });
    expect(withCast).toContain('【用户指定人物（必须严格采用，不得改名或增删）】');
    expect(withCast).toContain('陈默（主角）');

    const without = buildCanonPrompt(base);
    expect(without).not.toContain('用户指定人物');
  });
});

describe('可覆盖段（overrides）', () => {
  it('不传 overrides 时与代码默认完全一致', () => {
    expect(buildCanonPrompt(base)).toContain(DEFAULT_CANON_SKELETON);
  });

  it('覆盖骨架与要求时替换掉默认文本', () => {
    const prompt = buildCanonPrompt({
      ...base,
      overrides: { canonSkeleton: '【自定义骨架】只输出这几行', canonRequirements: '1. 自定义要求 {{totalVolumes}}' },
    });
    expect(prompt).toContain('【自定义骨架】只输出这几行');
    expect(prompt).not.toContain(DEFAULT_CANON_SKELETON);
    expect(prompt).not.toContain('主角必须平凡但有明确欲望');
    // 占位符由代码渲染，覆盖不会丢掉动态值
    expect(prompt).toContain('1. 自定义要求 4');
  });

  it('占位符仍按代码注入：角色词表与卷数来自代码', () => {
    const prompt = buildCanonPrompt(base);
    expect(prompt).toContain('必须覆盖 1 到 4 全部卷');
    expect(prompt).toContain('「主角」「配角」「反派」「路人」');
  });

  it('覆盖卷蓝图要求与摘要规格', () => {
    const blueprint = buildBlueprintPrompt({
      bookTitle: '书', volumeIndex: 2, startChapter: 6, endChapter: 10, chapterCount: 5,
      mainLineGoal: '目标', stageText: '当前阶段', previousVolumeText: '第1卷卷末：令牌背面有封印坐标。',
      overrides: { blueprintRequirements: '【要求】只准写一条。' },
    });
    expect(blueprint).toContain('【要求】只准写一条。');
    expect(blueprint).toContain('【本卷阶段】当前阶段');
    expect(blueprint).toContain('令牌背面有封印坐标');
    expect(blueprint).toContain('开篇硬性');
    expect(blueprint).not.toContain('卷内冲突逐章升级');

    const summary = buildSummaryPrompt('正文', { summarySpec: '只输出一行标题。' });
    expect(summary).toContain('只输出一行标题。');
    expect(summary).not.toContain('150-250 字客观摘要');
  });

  it('段文本校验：未知占位符与空内容都会被拦下（写入前的护栏）', () => {
    expect(validateSegmentText('含 {{totalVolumes}} 与 {{characterRoles}}')).toEqual([]);
    expect(validateSegmentText('含 {{totalVolume}}').join()).toContain('未知占位符');
    expect(validateSegmentText('   ').join()).toContain('内容为空');
    expect(validateSegmentText('未闭合 {{totalVolumes').join()).toContain('未闭合');
  });

  it('渲染时遇到未知占位符直接抛错，不发出畸形提示词', () => {
    expect(() => buildCanonPrompt({ ...base, overrides: { canonRequirements: '带坏占位符 {{nope}}' } }))
      .toThrow(/未知占位符/);
  });
});

describe('buildChapterPrompt 的文风块', () => {
  const chapterBase = {
    bookTitle: '测试书',
    chapterIndex: 5,
    canonText: '设定',
    castText: '人物',
    prevSummaries: '前情',
    outlineText: '细纲',
    redlineText: '红线',
    targetWords: { min: 1800, max: 2800 },
  };

  it('不传 styleBlock 时使用默认风格块（存量行为不变）', () => {
    expect(buildChapterPrompt(chapterBase)).toContain('签约级男频/女频通用');
  });

  it('传入预设块时替换默认风格块', () => {
    const custom = buildChapterPrompt({ ...chapterBase, styleBlock: '【风格基准·测试】只有这一行' });
    expect(custom).toContain('【风格基准·测试】只有这一行');
    expect(custom).not.toContain('签约级男频/女频通用');
  });

  it('卷级概要：有则注入，无则完全不留痕（含不留空行）', () => {
    const withoutSummaries = buildChapterPrompt(chapterBase);
    expect(withoutSummaries).not.toContain('已完成卷的概要');
    expect(withoutSummaries).not.toContain('\n\n\n');

    const withSummaries = buildChapterPrompt({ ...chapterBase, volumeSummaries: '第1卷：主角拿到账本。' });
    expect(withSummaries).toContain('【已完成卷的概要（更早的剧情，禁止与之矛盾或重演）】第1卷：主角拿到账本。');
    expect(withSummaries).not.toContain('\n\n\n');

    // 空串与不传等价：调用方拿到空文本时可以直接传下去，不必额外判空
    expect(buildChapterPrompt({ ...chapterBase, volumeSummaries: '' })).toBe(withoutSummaries);
  });

  it('人物当前状态：注入正文提示词；缺失时不留痕', () => {
    const without = buildChapterPrompt(chapterBase);
    expect(without).not.toContain('人物当前状态');

    const withStates = buildChapterPrompt({ ...chapterBase, characterStates: '陈默（关系：与温柚决裂）' });
    expect(withStates).toContain('【人物当前状态（仅列与初始设定的差异，以此为准）】陈默（关系：与温柚决裂）');
    expect(withStates).not.toContain('\n\n\n');
    expect(buildChapterPrompt({ ...chapterBase, characterStates: '' })).toBe(without);
  });

  it('每卷第一章注入上一卷交接，其他章节不重复', () => {
    const handoff = '第1卷卷末：门外传来敲门声。';
    const first = buildChapterPrompt({ ...chapterBase, volumeHandoff: handoff });
    expect(first).toContain('【上一卷交接（本章是每卷第一章，必须直接承接）】');
    expect(first).toContain('门外传来敲门声');
    expect(buildChapterPrompt(chapterBase)).not.toContain('上一卷交接');
  });
});

describe('buildVolumeSummaryPrompt', () => {
  it('要求结构化输出：散文概要 + 只列发生变化的人物状态', () => {
    const prompt = buildVolumeSummaryPrompt({
      bookTitle: '济世积分', volumeIndex: 2, chapterSummaries: 'ch6：新的阻力出现。\nch7：主角付出代价。',
    });
    expect(prompt).toContain('《济世积分》第2卷');
    expect(prompt).toContain('ch6：新的阻力出现。');
    expect(prompt).toContain('仍未回收的伏笔');
    expect(prompt).toContain('volume_summary');
    expect(prompt).toContain('character_states');
    // 只列发生变化的人物：避免把静态设定重复抄一遍
    expect(prompt).toContain('只列本卷**实际发生变化**的人物');
    expect(prompt).toContain('200-300 字');
  });
});

describe('buildReviewPrompt 的人物状态段', () => {
  const reviewBase = {
    chapterIndex: 5, content: '正文', wordCount: 2, chapterTask: '任务',
    outlineText: '细纲', canonText: '设定', castText: '人物', prevSummaries: '前情',
    redlineText: '红线', roleText: '角色', structText: '结构',
  };

  it('不传人物状态时与改造前一致（无多余空行）', () => {
    const prompt = buildReviewPrompt(reviewBase);
    expect(prompt).not.toContain('人物当前状态');
    expect(prompt).not.toContain('\n\n\n');
    expect(buildReviewPrompt({ ...reviewBase, characterStatesText: '' })).toBe(prompt);
  });

  it('传入人物状态时注入，并说明它用于判信息链断裂', () => {
    const prompt = buildReviewPrompt({ ...reviewBase, characterStatesText: '陈默（已知信息：账本存在）' });
    expect(prompt).toContain('【人物当前状态（判断"人物说出了他此刻还不该知道的信息"→ P0 信息链断裂）】');
    expect(prompt).toContain('陈默（已知信息：账本存在）');
    expect(prompt).not.toContain('\n\n\n');
  });
});