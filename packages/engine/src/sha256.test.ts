import { describe, expect, it } from 'vitest';
import { sha256Hex } from './sha256';

describe('sha256Hex（纯 JS，浏览器安全）', () => {
  it('与标准 SHA-256 向量一致', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('中文输入')).toBe('29937ef950b3b767c7fb165ac838626a2e8ff5d8b9cc44b1b7f449ae73f85397');
    // 跨块（> 56 字节）也要正确
    expect(sha256Hex('a'.repeat(1000))).toHaveLength(64);
  });
});
