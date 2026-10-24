import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/** canon 结构与失败分类的纯函数测试（不启动 HTTP 服务）。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-canon-unit-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { buildVolumes, validateCanon } = await import('./canon');
const { classifyLlmError } = await import('./llm');

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('validateCanon', () => {
  const valid = {
    worldview: { core_rules: [] },
    main_line: { overall_goal: '目标' },
    protagonist_team: [{ name: 'A' }, { name: 'B' }],
    invariant_rules: ['一', '二', '三'],
  };

  it('结构完整时通过', () => {
    expect(validateCanon(valid)).toEqual({ ok: true, issues: [] });
  });

  it('逐项列出缺失内容', () => {
    const result = validateCanon({ protagonist_team: [{ name: 'A' }], invariant_rules: ['一'] });
    expect(result.ok).toBe(false);
    expect(result.issues).toContain('缺少世界观');
    expect(result.issues).toContain('缺少主线');
    expect(result.issues).toContain('主角团至少 2 人');
    expect(result.issues).toContain('铁律至少 3 条');
  });

  it('null / 数组等异常输入不抛错', () => {
    expect(validateCanon(null).ok).toBe(false);
    expect(validateCanon([]).ok).toBe(false);
  });
});

describe('buildVolumes', () => {
  it('600 章 / 每卷 20 章 = 30 卷', () => {
    expect(buildVolumes(600, 20).volumes).toHaveLength(30);
  });

  it('1000 章 / 每卷 25 章 = 40 卷，末卷边界正确', () => {
    const volumes = buildVolumes(1000, 25).volumes;
    expect(volumes).toHaveLength(40);
    expect(volumes[39].volume_index).toBe(40);
  });

  it('不能整除时向上取整', () => {
    expect(buildVolumes(21, 20).volumes).toHaveLength(2);
  });

  it('异常参数至少返回 1 卷，避免空结构', () => {
    expect(buildVolumes(0, 0).volumes).toHaveLength(1);
  });
});

describe('classifyLlmError', () => {
  it('鉴权失败', () => {
    expect(classifyLlmError(new Error('DeepSeek 401: invalid api key'))).toBe('llm_auth');
    expect(classifyLlmError(new Error('403 Forbidden'))).toBe('llm_auth');
  });

  it('限流与额度', () => {
    expect(classifyLlmError(new Error('DeepSeek 429: rate limit'))).toBe('llm_rate_limit');
    expect(classifyLlmError(new Error('insufficient quota'))).toBe('llm_rate_limit');
  });

  it('超时与中断', () => {
    expect(classifyLlmError(new Error('The operation was aborted'))).toBe('llm_timeout');
    expect(classifyLlmError(new Error('timed out after 180000ms'))).toBe('llm_timeout');
  });

  it('上游 5xx 与空输出', () => {
    expect(classifyLlmError(new Error('DeepSeek 503: busy'))).toBe('llm_upstream');
    expect(classifyLlmError(new Error('LLM 输出为空'))).toBe('llm_empty');
  });

  it('未知异常兜底', () => {
    expect(classifyLlmError(new Error('boom'))).toBe('llm_unknown');
    expect(classifyLlmError(undefined)).toBe('llm_unknown');
  });
});
