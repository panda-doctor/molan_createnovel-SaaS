import { describe, expect, it } from 'vitest';
import { coverGradient, percent } from './format';

describe('coverGradient', () => {
  it('同一本书始终得到同一个配色（与列表顺序无关）', () => {
    expect(coverGradient('book-1')).toBe(coverGradient('book-1'));
    expect(coverGradient('8f14e45f-ea0a-4a1e-9c1a-2b3c4d5e6f70'))
      .toBe(coverGradient('8f14e45f-ea0a-4a1e-9c1a-2b3c4d5e6f70'));
  });

  it('多本书会分散到不同配色，不会全部同色', () => {
    const ids = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8', 'i9', 'j10'];
    expect(new Set(ids.map((id) => coverGradient(id))).size).toBeGreaterThan(1);
  });

  it('返回值始终是合法的渐变类名（含空字符串与中文书名）', () => {
    for (const seed of ['', 'x', '济世积分：我的开挂次数只剩三次']) {
      expect(coverGradient(seed)).toMatch(/^from-\[#[0-9A-Fa-f]+\] via-\[#[0-9A-Fa-f]+\] to-\[#[0-9A-Fa-f]+\]$/);
    }
  });
});

describe('percent', () => {
  it('总数为 0 时不除零', () => {
    expect(percent(3, 0)).toBe(0);
  });

  it('进度超过总数时封顶 100', () => {
    expect(percent(12, 10)).toBe(100);
  });
});