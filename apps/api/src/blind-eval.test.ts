import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const tempDir = mkdtempSync(join(tmpdir(), 'molan-blind-eval-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const db = await import('./db');
const blind = await import('./blind-eval');

beforeEach(() => {
  db.exec('DELETE FROM prompt_eval_runs');
  db.exec('DELETE FROM events');
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 临时库占用 */
  }
});

describe('真实模型盲评基础设施', () => {
  it('无真实 Key 且未 allowMock 时拒绝执行', async () => {
    await expect(blind.runBlindEvaluation({
      userId: 'no-key-user', caseId: 'modern-romance-v1/modern-romance-01', target: 'chapter', pairs: 2,
    })).rejects.toThrow(/真实模型盲评需要已绑定 API Key/);
  });

  it('allowMock 仅用于流水线：X/Y 隐藏版本标签，揭盲文件可映射', async () => {
    const result = await blind.runBlindEvaluation({
      userId: 'mock-user', caseId: 'modern-romance-v1/modern-romance-01', target: 'chapter',
      pairs: 2, seed: 42, allowMock: true, judge: true, actor: 'tester',
    });
    expect(result.mock).toBe(true);
    expect(result.pairs).toHaveLength(2);
    expect(result.revealKey).toHaveLength(2);
    expect(JSON.stringify(result.pairs)).not.toContain('legacy');
    expect(JSON.stringify(result.pairs)).not.toContain('WritingProfile');
    expect(result.pairs.every((pair) => pair.optionX.text.length > 0 && pair.optionY.text.length > 0)).toBe(true);
    expect(result.pairs[0].judge).toBeTruthy();
    for (const entry of result.revealKey) {
      expect(['legacy', 'profile']).toContain(entry.optionX);
      expect(['legacy', 'profile']).toContain(entry.optionY);
      expect(entry.optionX).not.toBe(entry.optionY);
      expect(entry.baselinePromptHash).toHaveLength(64);
      expect(entry.candidatePromptHash).toHaveLength(64);
    }
    expect(result.variables.mock).toBe(true);
    expect(result.warning).toContain('不足以形成盲评结论');
    const row = db.one<{ target: string; variables_json: string }>(
      'SELECT target, variables_json FROM prompt_eval_runs ORDER BY created_at DESC LIMIT 1',
    );
    expect(row?.target).toBe('blind-chapter');
    expect(row?.variables_json).toContain('"mode":"blind"');
  });

  it('style 盲评的 legacy/profile Prompt 哈希不同', async () => {
    const result = await blind.runBlindEvaluation({
      userId: 'mock-user', caseId: 'mystery-v1/mystery-02', target: 'style',
      pairs: 1, seed: 7, allowMock: true,
    });
    expect(result.revealKey[0].baselinePromptHash).not.toBe(result.revealKey[0].candidatePromptHash);
  });
});
