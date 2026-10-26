import { describe, expect, it } from 'vitest';
import { buildCanonPrompt, buildChapterPrompt } from './prompts';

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
});