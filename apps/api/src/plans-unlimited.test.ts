import { describe, expect, it } from 'vitest';
import { isUnlimited, limitsForUser, trialBlock, trialState, UNLIMITED_LIMITS } from './plans';

/**
 * 内部无限制账号的口径：
 * - unlimited=1/true 时绕过方案限额与试用到期
 * - 普通账号保持原有限额
 */
describe('内部无限制账号', () => {
  it('isUnlimited 兼容 1 / true / 0 / undefined', () => {
    expect(isUnlimited({ unlimited: 1 })).toBe(true);
    expect(isUnlimited({ unlimited: true })).toBe(true);
    expect(isUnlimited({ unlimited: 0 })).toBe(false);
    expect(isUnlimited({})).toBe(false);
    expect(isUnlimited(null)).toBe(false);
  });

  it('limitsForUser 对内部账号返回无限制口径', () => {
    const limits = limitsForUser({ plan: 'trial', unlimited: 1 });
    expect(limits).toBe(UNLIMITED_LIMITS);
    expect(limits.books).toBe(9999);
    expect(limits.chaptersPerDay).toBeNull();
    expect(limits.freeRegeneratePerChapter).toBeNull();
    expect(limits.volumeSize).toBe(30);
  });

  it('internal / super 两种身份都视为无限制', () => {
    expect(isUnlimited({ account_kind: 'super' })).toBe(true);
    expect(isUnlimited({ account_kind: 'customer' })).toBe(false);
    const limits = limitsForUser({ plan: 'trial', account_kind: 'super' });
    expect(limits).toBe(UNLIMITED_LIMITS);
    expect(limits.chaptersPerDay).toBeNull();
    expect(trialBlock({ plan: 'trial', trial_ends_at: '2000-01-01T00:00:00.000Z', account_kind: 'super' })).toBeNull();
  });

  it('普通账号仍按方案限额', () => {
    expect(limitsForUser({ plan: 'trial' })).toMatchObject({ books: 1, chaptersPerDay: 1, volumeSize: 3 });
    expect(limitsForUser({ plan: 'studio' })).toMatchObject({ books: 6, chaptersPerDay: 6 });
  });

  it('内部账号即使试用过期也不拦截', () => {
    const user = { plan: 'trial', trial_ends_at: '2000-01-01T00:00:00.000Z', unlimited: 1 };
    expect(trialState(user)).toEqual({ endsAt: null, daysLeft: null, expired: false });
    expect(trialBlock(user)).toBeNull();
  });

  it('普通试用过期仍拦截', () => {
    const user = { plan: 'trial', trial_ends_at: '2000-01-01T00:00:00.000Z' };
    expect(trialState(user).expired).toBe(true);
    expect(trialBlock(user)?.error).toBe('trial_expired');
  });
});
