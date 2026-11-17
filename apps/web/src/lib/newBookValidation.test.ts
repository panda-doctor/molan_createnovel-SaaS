import { describe, expect, it } from 'vitest';
import {
  BOOK_LIMITS, DEFAULT_BOOK_FORM, clampNumber, effectiveVolumeSize, hasBookFormErrors,
  totalVolumes, validateBookForm,
} from './newBookValidation';

describe('clampNumber', () => {
  it('钳制到区间并取整', () => {
    expect(clampNumber(3, 5, 1000)).toBe(5);
    expect(clampNumber(2000, 5, 1000)).toBe(1000);
    expect(clampNumber(20.6, 5, 1000)).toBe(21);
    expect(clampNumber(Number.NaN, 5, 1000)).toBe(5);
  });
});

describe('effectiveVolumeSize', () => {
  it('试用档收敛到 3 章', () => {
    expect(effectiveVolumeSize(25, 3)).toBe(3);
    expect(effectiveVolumeSize(3, 3)).toBe(3);
  });

  it('创作者不受影响', () => {
    expect(effectiveVolumeSize(25, 30)).toBe(25);
  });

  it('未知上限时只做本地边界钳制', () => {
    expect(effectiveVolumeSize(99, undefined)).toBe(BOOK_LIMITS.volumeSize.max);
    expect(effectiveVolumeSize(1, undefined)).toBe(BOOK_LIMITS.volumeSize.min);
  });
});

describe('totalVolumes', () => {
  it('1000 章 / 每卷 25 章 = 40 卷', () => {
    expect(totalVolumes(1000, 25)).toBe(40);
  });

  it('600 章 / 每卷 20 章 = 30 卷', () => {
    expect(totalVolumes(600, 20)).toBe(30);
  });

  it('不能整除时向上取整', () => {
    expect(totalVolumes(21, 20)).toBe(2);
    expect(totalVolumes(20, 20)).toBe(1);
  });
});

describe('validateBookForm', () => {
  const valid = {
    ...DEFAULT_BOOK_FORM,
    title: '济世积分',
    genre: '都市校园·系统流',
    topic: '江海大学学生觉醒济世积分系统，每次使用都要付出代价',
  };

  it('默认表单填入必填项后通过', () => {
    expect(validateBookForm(valid)).toEqual({});
    expect(hasBookFormErrors(validateBookForm(valid))).toBe(false);
  });

  it('书名、题材、主题边界与服务端一致', () => {
    expect(validateBookForm({ ...valid, title: '' }).title).toBeTruthy();
    expect(validateBookForm({ ...valid, title: 'x'.repeat(41) }).title).toBeTruthy();
    expect(validateBookForm({ ...valid, genre: '' }).genre).toBeTruthy();
    expect(validateBookForm({ ...valid, topic: '太短' }).topic).toBeTruthy();
    expect(validateBookForm({ ...valid, topic: 'x'.repeat(401) }).topic).toBeTruthy();
    expect(validateBookForm({ ...valid, coreSetting: 'x'.repeat(601) }).coreSetting).toBeTruthy();
  });

  it('章数与字数越界时报错，避免触发服务端 400', () => {
    expect(validateBookForm({ ...valid, totalChapters: 4 }).totalChapters).toBeTruthy();
    expect(validateBookForm({ ...valid, totalChapters: 1001 }).totalChapters).toBeTruthy();
    expect(validateBookForm({ ...valid, volumeSize: 2 }).volumeSize).toBeTruthy();
    expect(validateBookForm({ ...valid, volumeSize: 31 }).volumeSize).toBeTruthy();
    expect(validateBookForm({ ...valid, wordsPerChapter: 1799 }).wordsPerChapter).toBeTruthy();
    expect(validateBookForm({ ...valid, wordsPerChapter: 2601 }).wordsPerChapter).toBeTruthy();
  });
});
