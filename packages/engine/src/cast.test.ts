import { describe, expect, it } from 'vitest';
import { CHARACTER_ROLES, orderCast, pickCast, roleRank } from './cast';

function person(name: string, role?: string): { name: string; role?: string } {
  return { name, role };
}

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