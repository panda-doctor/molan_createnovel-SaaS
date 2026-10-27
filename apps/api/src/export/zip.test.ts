import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createZip, crc32, safeFileName } from './zip';

/**
 * ZIP 写入器的验证策略：结构断言 + **交给系统解压器实测**。
 * 自己写的容器格式必须能被真实工具打开，否则"测试通过"没有意义。
 */

const FIXED_DATE = new Date(2026, 0, 2, 3, 4, 6);

describe('CRC32', () => {
  it('与已知取值一致（标准测试向量）', () => {
    expect(crc32(Buffer.from(''))).toBe(0);
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.from('hello'))).toBe(0x3610a686);
  });
});

describe('ZIP 结构', () => {
  const zip = createZip([
    { name: 'a.txt', data: Buffer.from('第一本的内容', 'utf8') },
    { name: 'b.docx', data: Buffer.from('第二本', 'utf8') },
  ], FIXED_DATE);

  it('包含本地头 / 中央目录 / EOCD 三个签名', () => {
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.includes(Buffer.from([0x50, 0x4b, 0x01, 0x02]))).toBe(true);
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  });

  it('EOCD 记录的条目数与实际一致', () => {
    expect(zip.readUInt16LE(zip.length - 22 + 8)).toBe(2);
    expect(zip.readUInt16LE(zip.length - 22 + 10)).toBe(2);
  });

  it('通用标志位带 UTF-8 位（中文文件名不乱码）', () => {
    expect(zip.readUInt16LE(6) & 0x0800).toBe(0x0800);
  });

  it('空列表产出合法的空包', () => {
    const empty = createZip([], FIXED_DATE);
    expect(empty.length).toBe(22);
    expect(empty.readUInt32LE(0)).toBe(0x06054b50);
    expect(empty.readUInt16LE(10)).toBe(0);
  });
});

describe('交给系统解压器实测', () => {
  it('Windows 资源管理器同款实现能解出正确文件名与内容', () => {
    const dir = mkdtempSync(join(tmpdir(), 'molan-zip-'));
    try {
      const zipPath = join(dir, 'batch.zip');
      writeFileSync(zipPath, createZip([
        { name: '济世积分.txt', data: Buffer.from('正文甲乙丙', 'utf8') },
        { name: '长夜将明.txt', data: Buffer.from('另一个故事', 'utf8') },
      ], FIXED_DATE));

      // 用 PowerShell 的 Expand-Archive 解开（Windows 自带，最能代表用户实际体验）
      execFileSync('powershell', [
        '-NoProfile', '-Command',
        `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${join(dir, 'out')}' -Force`,
      ], { stdio: 'pipe' });

      const { readFileSync } = require('node:fs') as typeof import('node:fs');
      expect(readFileSync(join(dir, 'out', '济世积分.txt'), 'utf8')).toBe('正文甲乙丙');
      expect(readFileSync(join(dir, 'out', '长夜将明.txt'), 'utf8')).toBe('另一个故事');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('文件名净化', () => {
  it('去掉目录分隔符与危险字符，防止逃出目录', () => {
    expect(safeFileName('../../etc/passwd')).toBe('.._.._etc_passwd');
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
    expect(safeFileName('结尾有省略号...')).toBe('结尾有省略号');
    expect(safeFileName('   ')).toBe('untitled');
    expect(safeFileName('', '书')).toBe('书');
  });

  it('超长标题被截断', () => {
    expect(safeFileName('长'.repeat(200)).length).toBe(80);
  });
});