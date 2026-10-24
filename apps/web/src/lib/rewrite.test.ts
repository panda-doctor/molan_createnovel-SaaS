import { describe, expect, it } from 'vitest';
import { replaceSelection } from './rewrite';

describe('replaceSelection', () => {
  it('原选区未变化时原位替换', () => {
    const content = '开头，旧句子，结尾。';
    const result = replaceSelection(content, { start: 3, end: 6, text: '旧句子' }, '新句子');
    expect(result).toBe('开头，新句子，结尾。');
  });

  it('正文发生位移时按文本重新定位', () => {
    const content = '新增一段。开头，旧句子，结尾。';
    const result = replaceSelection(content, { start: 0, end: 3, text: '旧句子' }, '新句子');
    expect(result).toBe('新增一段。开头，新句子，结尾。');
  });

  it('找到多处时选择离原位置最近的一处', () => {
    const content = '旧句子 A，旧句子 B';
    const result = replaceSelection(content, { start: 7, end: 10, text: '旧句子' }, '新');
    expect(result).toBe('旧句子 A，新 B');
  });

  it('选区文字已不存在时返回 null，不盲目插入', () => {
    expect(replaceSelection('完全不同的正文', { start: 0, end: 3, text: '旧句子' }, '新')).toBeNull();
  });

  it('空选区返回 null', () => {
    expect(replaceSelection('正文', { start: 0, end: 0, text: '' }, '新')).toBeNull();
  });
});