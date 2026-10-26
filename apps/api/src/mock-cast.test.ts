import { describe, expect, it } from 'vitest';
import { applyCast, castFromCanon, defaultCast, mockCast } from './mock-cast';
import { composeChapter, mockCanon, mockSummary } from './mock';

/**
 * 演示模式：这些用例锁死两件事——
 *   1. 每本演示书的人物按 topic 确定性变化（不再共用同一套人）；
 *   2. 演示正文/摘要里的人名与这本书的 canon 一致（作者手改人名后也要跟着变）。
 */

describe('mockCast 的确定性', () => {
  it('同一 topic 每次得到同一组人', () => {
    expect(mockCast('校园兼职骗局')).toEqual(mockCast('校园兼职骗局'));
  });

  it('不同 topic 会换人（不再是所有书共用一套）', () => {
    const heroes = new Set(Array.from({ length: 24 }, (_, index) => mockCast(`题材-${index}`).hero.name));
    expect(heroes.size).toBeGreaterThan(1);
  });

  it('空 topic 也能取到一组人', () => {
    expect(mockCast('').hero.name.length).toBeGreaterThan(0);
  });
});

describe('applyCast 人名替换', () => {
  it('语料里的基准人名被替换掉', () => {
    const base = defaultCast();
    const cast = { ...base, hero: { ...base.hero, name: '林昭' } };
    const text = applyCast('陈默停下脚步，看向走廊尽头。', cast);
    expect(text).toContain('林昭');
    expect(text).not.toContain('陈默');
  });

  it('单遍替换：两个名字互换时不会连锁吞并', () => {
    const base = defaultCast();
    const cast = {
      ...base,
      hero: { ...base.hero, name: '温柚' },
      partner: { ...base.partner, name: '陈默' },
    };
    expect(applyCast('陈默和温柚', cast)).toBe('温柚和陈默');
  });
});

describe('演示正文与 canon 保持一致', () => {
  it('章节正文使用 canon 里的主角名', () => {
    const canon = mockCanon('一个关于校园兼职渠道的悬疑故事');
    const cast = castFromCanon(canon, '一个关于校园兼职渠道的悬疑故事');
    expect(composeChapter(1, cast)).toContain(cast.hero.name);
  });

  it('作者手改人名后，正文与摘要跟着变', () => {
    const canon = {
      protagonist_team: [
        { id: 'C01', role: '主角', name: '自定义主角' },
        { id: 'C02', role: '配角', name: '自定义同伴' },
      ],
      antagonist_profiles: [{ id: 'C90', role: '反派', name: '自定义反派' }],
    };
    const cast = castFromCanon(canon, '任意题材');
    expect(cast.hero.name).toBe('自定义主角');
    expect(cast.villain.name).toBe('自定义反派');

    const text = composeChapter(2, cast);
    expect(text).toContain('自定义主角');
    expect(text).not.toContain('陈默');

    const summary = mockSummary(text, 1, cast);
    expect(summary).toContain('自定义主角');
    expect(summary).toContain('自定义同伴');
    expect(summary).not.toContain('陈默');
  });

  it('角色数组乱序时仍取到 role=主角 的那位', () => {
    const canon = { protagonist_team: [{ role: '配角', name: '配角甲' }, { role: '主角', name: '主角乙' }] };
    expect(castFromCanon(canon, '任意题材').hero.name).toBe('主角乙');
  });

  it('canon 缺席或字段不全时回落到 topic 池，不抛错', () => {
    expect(castFromCanon(null, '任意题材').hero.name).toBe(mockCast('任意题材').hero.name);
    expect(castFromCanon({}, '任意题材').partner.name).toBe(mockCast('任意题材').partner.name);
    expect(castFromCanon({ protagonist_team: [{ role: '主角', name: '   ' }] }, '任意题材').hero.name)
      .toBe(mockCast('任意题材').hero.name);
  });
});

describe('mockCanon 产出的设定卡本身可用', () => {
  it('满足服务端校验门槛（≥2 名主角团、≥3 条铁律）', () => {
    const canon = mockCanon('测试题材') as Record<string, unknown>;
    expect((canon.protagonist_team as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect((canon.invariant_rules as unknown[]).length).toBeGreaterThanOrEqual(3);
    expect(canon.worldview).toBeTruthy();
    expect(canon.main_line).toBeTruthy();
  });

  it('反派结构不含世界观专用的 org 字段', () => {
    const canon = mockCanon('测试题材') as Record<string, unknown>;
    const villains = canon.antagonist_profiles as Array<Record<string, unknown>>;
    expect(villains[0].org).toBeUndefined();
    expect(villains[0].mask_identity).toBeTruthy();
  });
});