import { describe, expect, it } from 'vitest';
import { buildCanonPrompt } from './prompts';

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