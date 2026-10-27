import { describe, expect, it } from 'vitest';
import { DEFAULT_BOOK_POLICIES, MAX_RECENT_CHAPTERS, isDefaultPolicies, normalizeBookPolicies } from './book-policies';

/**
 * 书级策略的安全性靠两点保证：
 *   1. 缺失/脏数据一律回落默认值 —— 而默认值等于改造前的硬编码行为；
 *   2. 所有数值都夹紧到合法区间 —— 配比或记忆窗口失控会直接烧模型预算。
 */
describe('书级策略默认值', () => {
  it('不配置时等于改造前的硬编码行为', () => {
    expect(DEFAULT_BOOK_POLICIES.memory.recentChapters).toBe(3);
    expect(DEFAULT_BOOK_POLICIES.cast).toEqual({ always: 2, rotate: 1, rotateVillainEvery: 3 });
  });

  it('null / undefined / 空对象 / 非对象都回落默认值', () => {
    for (const raw of [null, undefined, {}, [], 'x', 42, true]) {
      expect(normalizeBookPolicies(raw)).toEqual(DEFAULT_BOOK_POLICIES);
    }
  });

  it('部分配置只覆盖给出的字段', () => {
    const partial = normalizeBookPolicies({ cast: { always: 4 } });
    expect(partial.cast.always).toBe(4);
    expect(partial.cast.rotate).toBe(DEFAULT_BOOK_POLICIES.cast.rotate);
    expect(partial.memory.recentChapters).toBe(3);

    const memoryOnly = normalizeBookPolicies({ memory: { recentChapters: 8 } });
    expect(memoryOnly.memory.recentChapters).toBe(8);
    expect(memoryOnly.cast).toEqual(DEFAULT_BOOK_POLICIES.cast);
  });
});

describe('书级策略夹紧', () => {
  it('记忆窗口限制在 0..10，0 表示不注入摘要', () => {
    expect(normalizeBookPolicies({ memory: { recentChapters: 0 } }).memory.recentChapters).toBe(0);
    expect(normalizeBookPolicies({ memory: { recentChapters: 999 } }).memory.recentChapters).toBe(MAX_RECENT_CHAPTERS);
    expect(normalizeBookPolicies({ memory: { recentChapters: -5 } }).memory.recentChapters).toBe(0);
    expect(normalizeBookPolicies({ memory: { recentChapters: 3.7 } }).memory.recentChapters).toBe(3);
    expect(normalizeBookPolicies({ memory: { recentChapters: 'abc' } }).memory.recentChapters).toBe(3);
  });

  it('配比越界被夹紧，不会出现 0 个人或几十个人', () => {
    const wide = normalizeBookPolicies({ cast: { always: 99, rotate: 99, rotateVillainEvery: 99 } });
    expect(wide.cast.always).toBe(6);
    expect(wide.cast.rotate).toBe(4);
    expect(wide.cast.rotateVillainEvery).toBe(20);

    const narrow = normalizeBookPolicies({ cast: { always: 0, rotate: -1, rotateVillainEvery: -1 } });
    expect(narrow.cast.always).toBe(1);
    expect(narrow.cast.rotate).toBe(0);
    expect(narrow.cast.rotateVillainEvery).toBe(0);
  });

  it('未知字段被忽略，不影响已识别字段', () => {
    const policies = normalizeBookPolicies({ cast: { always: 3, nope: 1 }, memory: { recentChapters: 5, extra: true } });
    expect(policies.cast.always).toBe(3);
    expect(policies.memory.recentChapters).toBe(5);
  });
});

describe('isDefaultPolicies', () => {
  it('能识别"全默认"，用于避免给存量书写入无意义的策略行', () => {
    expect(isDefaultPolicies(DEFAULT_BOOK_POLICIES)).toBe(true);
    expect(isDefaultPolicies(normalizeBookPolicies({}))).toBe(true);
    expect(isDefaultPolicies(normalizeBookPolicies({ cast: { always: 3 } }))).toBe(false);
    expect(isDefaultPolicies(normalizeBookPolicies({ memory: { recentChapters: 5 } }))).toBe(false);
  });
});