import { describe, expect, it } from 'vitest';
import { CUSTOM_GENRE, GENRES, genreHint, genreOptions } from './genres';
import { BOOK_LIMITS, DEFAULT_BOOK_FORM } from './newBookValidation';

describe('题材预设', () => {
  it('默认题材必须在预设里，否则新建页会多出一个冗余选项', () => {
    expect(GENRES.some((item) => item.value === DEFAULT_BOOK_FORM.genre)).toBe(true);
  });

  it('每一条都满足服务端的题材长度约束', () => {
    for (const item of GENRES) {
      expect(item.value.length).toBeGreaterThanOrEqual(BOOK_LIMITS.genre.min);
      expect(item.value.length).toBeLessThanOrEqual(BOOK_LIMITS.genre.max);
      expect(item.value.trim()).toBe(item.value);
      expect(item.hint.length).toBeGreaterThan(0);
    }
  });

  it('题材值唯一，且不与自定义占位值冲突', () => {
    const values = GENRES.map((item) => item.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values).not.toContain(CUSTOM_GENRE);
  });

  it('存量书的题材不在预设里时插到最前，而不是丢失', () => {
    const options = genreOptions('赛博修仙·炼体流');
    expect(options[0].value).toBe('赛博修仙·炼体流');
    expect(options).toHaveLength(GENRES.length + 1);
  });

  it('预设内的题材不重复插入', () => {
    expect(genreOptions(DEFAULT_BOOK_FORM.genre)).toBe(GENRES);
    expect(genreOptions('')).toBe(GENRES);
  });

  it('hint 覆盖预设与自定义两种情况', () => {
    expect(genreHint(DEFAULT_BOOK_FORM.genre)).toBe(GENRES[0].hint);
    expect(genreHint('不存在的题材')).toContain('自定义题材');
  });
});