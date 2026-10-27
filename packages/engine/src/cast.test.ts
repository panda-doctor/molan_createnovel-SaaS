import { describe, expect, it } from 'vitest';
import { CHARACTER_ROLES, DEFAULT_CAST_POLICY, normalizeCastPolicy, orderCast, pickCast, roleRank } from './cast';

function person(name: string, role?: string): { name: string; role?: string } {
  return { name, role };
}

describe('cast 配比策略', () => {
  const team = [
    { id: 'C01', role: '主角', name: '甲' },
    { id: 'C02', role: '配角', name: '乙' },
    { id: 'C03', role: '配角', name: '丙' },
    { id: 'C04', role: '配角', name: '丁' },
    { id: 'C05', role: '路人', name: '戊' },
  ];
  const villains = [{ id: 'C90', role: '反派', name: '反派甲' }, { id: 'C91', role: '反派', name: '反派乙' }];

  it('不传策略时与历史硬编码完全一致（每章 2 人 + 每 3 章换 1 名反派）', () => {
    for (const index of [1, 2, 3, 4, 5, 6, 7]) {
      const expected = index % 3 === 0
        ? [...team.slice(0, 2), villains[0]]
        : [...team.slice(0, 2), team[2]];
      expect(pickCast(team, villains, index)).toEqual(expected);
    }
  });

  it('always 可调：群像书可以让每章多带几个人', () => {
    // always 之外还有 rotate 席位，所以 { always: 4 } 默认会得到 5 人（第 5 位是轮换位）
    expect(pickCast(team, villains, 1, { always: 4 }).map((item) => item.name)).toEqual(['甲', '乙', '丙', '丁', '戊']);
    // 关掉轮换就精确等于 always
    expect(pickCast(team, villains, 1, { always: 4, rotate: 0 }).map((item) => item.name)).toEqual(['甲', '乙', '丙', '丁']);
    expect(pickCast(team, villains, 3, { always: 4, rotate: 0 }).map((item) => item.name)).toEqual(['甲', '乙', '丙', '丁']);
  });

  it('rotate 可调：一次轮换多个席位；0 表示不轮换', () => {
    expect(pickCast(team, villains, 1, { rotate: 2 }).map((item) => item.name)).toEqual(['甲', '乙', '丙', '丁']);
    expect(pickCast(team, villains, 1, { rotate: 0 }).map((item) => item.name)).toEqual(['甲', '乙']);
  });

  it('rotateVillainEvery 可调：0 表示从不注入反派，2 表示隔章一次', () => {
    expect(pickCast(team, villains, 3, { rotateVillainEvery: 0 }).some((item) => item.role === '反派')).toBe(false);
    expect(pickCast(team, villains, 2, { rotateVillainEvery: 2 }).some((item) => item.role === '反派')).toBe(true);
    expect(pickCast(team, villains, 3, { rotateVillainEvery: 2 }).some((item) => item.role === '反派')).toBe(false);
  });

  it('脏数据被夹紧：注入人数不会失控', () => {
    expect(normalizeCastPolicy({ always: 999 }).always).toBe(6);
    expect(normalizeCastPolicy({ always: 0 }).always).toBe(1);
    expect(normalizeCastPolicy({ always: -3 }).always).toBe(1);
    expect(normalizeCastPolicy({ rotate: 999 }).rotate).toBe(4);
    expect(normalizeCastPolicy({ rotateVillainEvery: -1 }).rotateVillainEvery).toBe(0);
    expect(normalizeCastPolicy({ always: Number.NaN }).always).toBe(2);
    expect(normalizeCastPolicy({ always: 'abc' as unknown as number }).always).toBe(2);
    expect(normalizeCastPolicy(null)).toEqual(DEFAULT_CAST_POLICY);
    expect(normalizeCastPolicy(undefined)).toEqual(DEFAULT_CAST_POLICY);
  });

  it('注入人数永远不超过 always + rotate（模型预算可控）', () => {
    const heroes = Array.from({ length: 20 }, (_, i) => ({ id: `C${i}`, role: '配角', name: `${i}` }));
    const fourVillains = [1, 2, 3, 4].map((i) => ({ id: `V${i}`, role: '反派', name: `反派${i}` }));

    // 反派轮换位生效时：6 + 4 = 10
    expect(pickCast(heroes, fourVillains, 3, { always: 6, rotate: 4, rotateVillainEvery: 1 })).toHaveLength(10);
    // 反派不足时不会凭空补人，只用实际存在的数量
    expect(pickCast(heroes, villains, 3, { always: 6, rotate: 4, rotateVillainEvery: 1 })).toHaveLength(8);
    // 主角团不足时也不会超过实际人数
    expect(pickCast(team, villains, 1, { always: 6, rotate: 4 })).toHaveLength(team.length);
  });
});

describe('roleRank', () => {
  it('四项词表按 主角 < 配角 < 反派 < 路人 排', () => {
    expect(CHARACTER_ROLES).toEqual(['主角', '配角', '反派', '路人']);
    expect(roleRank('主角')).toBe(0);
    expect(roleRank('配角')).toBe(1);
    expect(roleRank('反派')).toBe(2);
    expect(roleRank('路人')).toBe(3);
  });

  it('历史写法（女主/重要同伴）与配角同级，不会被排到最后', () => {
    expect(roleRank('女主')).toBe(roleRank('配角'));
    expect(roleRank('重要同伴')).toBe(1);
    expect(roleRank(undefined)).toBe(1);
    expect(roleRank('   ')).toBe(1);
    expect(roleRank(123)).toBe(1);
  });
});

describe('orderCast', () => {
  it('主角一定排到最前，哪怕它原本在最后一位', () => {
    const ordered = orderCast([person('路人甲', '路人'), person('温柚', '女主'), person('陈默', '主角')]);
    expect(ordered.map((item) => item.name)).toEqual(['陈默', '温柚', '路人甲']);
  });

  it('同一定位内保持作者给定的顺序（稳定排序）', () => {
    const ordered = orderCast([person('A', '配角'), person('B', '配角'), person('C', '路人')]);
    expect(ordered.map((item) => item.name)).toEqual(['A', 'B', 'C']);
  });

  it('不改写原数组：编辑器里仍是作者的排列', () => {
    const source = [person('路人甲', '路人'), person('陈默', '主角')];
    orderCast(source);
    expect(source.map((item) => item.name)).toEqual(['路人甲', '陈默']);
  });

  it('空数组与缺 role 都安全', () => {
    expect(orderCast([])).toEqual([]);
    expect(orderCast([person('A'), person('B')]).map((item) => item.name)).toEqual(['A', 'B']);
  });
});

describe('pickCast', () => {
  const team = [person('路人甲', '路人'), person('陈默', '主角'), person('温柚', '配角'), person('老周', '配角')];
  const villains = [person('钱四海', '反派')];

  it('路人排在列表最前也不会挤掉主角', () => {
    const picked = pickCast([person('路人甲', '路人'), person('陈默', '主角')], [], 1);
    expect(picked[0].name).toBe('陈默');
  });

  it('前 2 位是排序后的主角与配角；第 3 位取第 3 名主角团成员', () => {
    expect(pickCast(team, villains, 1).map((item) => item.name)).toEqual(['陈默', '温柚', '老周']);
  });

  it('每 3 章第 3 位换成 1 名反派', () => {
    expect(pickCast(team, villains, 3).map((item) => item.name)).toEqual(['陈默', '温柚', '钱四海']);
    expect(pickCast(team, villains, 6).map((item) => item.name)).toEqual(['陈默', '温柚', '钱四海']);
  });

  it('人物不足 3 人或没有反派时不报错', () => {
    expect(pickCast([person('陈默', '主角')], [], 1).map((item) => item.name)).toEqual(['陈默']);
    expect(pickCast(team, [], 1).map((item) => item.name)).toEqual(['陈默', '温柚', '老周']);
    expect(pickCast([], [], 3)).toEqual([]);
  });
});