import { describe, expect, it } from 'vitest';
import { ORIENTATIONS, randomOrientation } from './orientation';

describe('人设取向池', () => {
  it('至少 8 条，每条都是「取向名：具体做法」且不重复', () => {
    expect(ORIENTATIONS.length).toBeGreaterThanOrEqual(8);
    for (const item of ORIENTATIONS) {
      expect(item).toContain('：');
      expect(item.length).toBeGreaterThan(12);
    }
    expect(new Set(ORIENTATIONS).size).toBe(ORIENTATIONS.length);
  });

  it('randomOrientation 永远落在池内（含边界与非法随机值）', () => {
    for (const value of [0, 0.5, 0.999999, 1, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(ORIENTATIONS).toContain(randomOrientation(() => value));
    }
  });

  it('能取到多条不同取向，不是常量', () => {
    const picked = new Set(Array.from({ length: 60 }, () => randomOrientation()));
    expect(picked.size).toBeGreaterThan(1);
  });
});