import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/** 审核分级、降级与留痕的单测（不联网）。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-moderation-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.MODERATION_PROVIDER = 'keyword';

const { assertContentAllowed, moderateText, ModerationBlockedError } = await import('./moderation');
const { checkKeywords, keywordDecision } = await import('./moderation/keywords');
const { decideByLabels } = await import('./moderation/aliyun');
const { config } = await import('./config');
const { one } = await import('./db');

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('关键词兜底', () => {
  it('高危词判 block', () => {
    const hits = checkKeywords('这里提供毒品交易渠道');
    expect(keywordDecision(hits)).toBe('block');
  });

  it('营销词判 review', () => {
    const hits = checkKeywords('加微信领资料，日赚千元');
    expect(keywordDecision(hits)).toBe('review');
  });

  it('正常文本 pass', () => {
    expect(keywordDecision(checkKeywords('江海大学学生觉醒积分系统'))).toBe('pass');
  });
});

describe('阿里云标签映射', () => {
  it('色情/政治/暴力标签阻断', () => {
    expect(decideByLabels(['porn'])).toBe('block');
    expect(decideByLabels(['political_content'])).toBe('block');
    expect(decideByLabels(['violence'])).toBe('block');
  });

  it('广告与辱骂转人工', () => {
    expect(decideByLabels(['ad'])).toBe('review');
    expect(decideByLabels(['abuse'])).toBe('review');
  });

  it('正常标签通过', () => {
    expect(decideByLabels(['normal'])).toBe('pass');
  });
});

describe('moderateText', () => {
  it('正常文本通过并写入哈希留痕', async () => {
    const verdict = await moderateText({
      text: '一个关于旧城区连环失窃案的悬疑故事',
      scene: 'book_input',
      userId: 'user-moderation',
    });
    expect(verdict.decision).toBe('pass');
    expect(verdict.degraded).toBe(false);

    const row = one<{ text_hash: string; categories: string }>(
      'SELECT text_hash, categories FROM moderation_logs ORDER BY created_at DESC LIMIT 1',
    );
    expect(row?.text_hash).toHaveLength(32);
    expect(row?.text_hash).not.toContain('旧城区');
  });

  it('高危文本抛出 ModuleBlockedError', async () => {
    await expect(assertContentAllowed({
      text: '出售冰毒与枪支交易',
      scene: 'book_input',
      userId: 'user-moderation',
    })).rejects.toBeInstanceOf(ModerationBlockedError);
  });

  it('配置 aliyun 但缺少密钥时降级为关键词并标记 degraded', async () => {
    const original = config.moderationProvider;
    config.moderationProvider = 'aliyun';
    try {
      const verdict = await moderateText({
        text: '正常的校园故事',
        scene: 'chapter_output',
        userId: 'user-moderation',
      });
      expect(verdict.degraded).toBe(true);
      expect(verdict.provider).toBe('keyword');
      expect(verdict.decision).toBe('pass');
    } finally {
      config.moderationProvider = original;
    }
  });
});
