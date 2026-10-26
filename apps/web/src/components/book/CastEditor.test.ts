import { describe, expect, it } from 'vitest';
import { MAX_CAST, MIN_CAST, arcToText, canRemoveCharacter, nextCharacterId, textToArc } from './CastEditor';
import type { CanonCharacter } from '../../lib/types';

function team(...ids: string[]): CanonCharacter[] {
  return ids.map((id) => ({ id, role: '同伴', name: id }));
}

describe('nextCharacterId', () => {
  it('空名单从 C01 开始', () => {
    expect(nextCharacterId([])).toBe('C01');
  });

  it('填补空出的编号，不留永久空洞', () => {
    expect(nextCharacterId(team('C01', 'C03'))).toBe('C02');
    expect(nextCharacterId(team('C02'))).toBe('C01');
  });

  it('不与反派命名空间（C90+）撞号', () => {
    const dense = Array.from({ length: 89 }, (_, index) => `C${String(index + 1).padStart(2, '0')}`);
    expect(nextCharacterId(team(...dense))).not.toBe('C90');
  });
});

describe('删除下限', () => {
  it('等于最小人数时不可删（与服务端 canon_invalid 门槛一致）', () => {
    expect(MIN_CAST).toBe(2);
    expect(canRemoveCharacter(team('C01', 'C02'))).toBe(false);
    expect(canRemoveCharacter(team('C01', 'C02', 'C03'))).toBe(true);
  });
});

describe('成长弧线往返转换', () => {
  it('数组 ↔ 一行一条', () => {
    expect(arcToText(['起点', '转折', '终点'])).toBe('起点\n转折\n终点');
    expect(textToArc('起点\n\n  转折  \n终点\n')).toEqual(['起点', '转折', '终点']);
  });

  it('空值安全：模型可能不产出 growth_arc', () => {
    expect(arcToText(undefined)).toBe('');
    expect(textToArc('')).toEqual([]);
  });
});

describe('人数上限', () => {
  it('最多 8 人，避免设定卡长到无法注入提示词', () => {
    expect(MAX_CAST).toBe(8);
  });
});