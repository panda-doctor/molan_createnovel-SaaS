import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * P1 回归：LLM 错误语义、预算升级与取消信号。
 * 关键点：
 *   - length + 空内容 → llm_budget，预算放大一次，最多 2 次
 *   - length + 有内容 → llm_truncated，不把截断正文当成功
 *   - 401/content_filter → 不重试
 *   - 空 stop → 只重试一次
 *   - 取消 → llm_cancelled，1 次
 *   - 厂商拒绝更大的 max_tokens → 回落原预算
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-llm-budget-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, many } = await import('./db');
const { callLlm, LlmCallError } = await import('./llm');
const { registerJob, markCancelled, clearJob } = await import('./job-cancel');

type FetchHandler = (url: string, init: RequestInit) => Promise<Response> | Response;

let handler: FetchHandler = async () => {
  throw new Error('handler not set');
};
let requests: Array<Record<string, any>> = [];

vi.stubGlobal('fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  requests.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, any>);
  return handler(url, init ?? {});
});

function reply(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function completion(content: string, finishReason: string, reasoning = ''): Record<string, unknown> {
  return {
    choices: [{
      message: { content, ...(reasoning ? { reasoning_content: reasoning } : {}) },
      finish_reason: finishReason,
    }],
    usage: { prompt_tokens: 10, completion_tokens: 20 },
  };
}

beforeAll(() => {
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, created_at)
     VALUES ('u-budget', 'budget@example.com', '预算测试', 'hash', 'creator', 'active', '13900000011', ?)`,
    '2026-01-01T00:00:00.000Z',
  );
  exec(
    `INSERT INTO api_keys (user_id, cipher, last4, provider, model, status, updated_at)
     VALUES ('u-budget', 'cipher', '1234', 'deepseek', 'deepseek-chat', 'active', ?)`,
    '2026-01-01T00:00:00.000Z',
  );
});

afterEach(() => {
  requests = [];
  clearJob('job-budget');
  clearJob('job-cancel');
});

afterAll(() => {
  vi.unstubAllGlobals();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

function call(jobId = 'job-budget'): ReturnType<typeof callLlm> {
  return callLlm({
    userId: 'u-budget',
    apiKey: 'sk-test-123456789',
    prompt: '写一章正文',
    maxTokens: 8192,
    jobId,
    mock: () => 'mock',
  });
}

describe('LLM 预算与错误语义', () => {
  it('length + 空内容：预算放大一次后仍空则失败，不再原样重试', async () => {
    handler = () => reply(completion('', 'length', '思考内容'.repeat(10)));

    const error = await call().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LlmCallError);
    expect((error as InstanceType<typeof LlmCallError>).code).toBe('llm_budget');

    expect(requests.map((body) => body.max_tokens)).toEqual([8192, 12288]);
    const row = many<{
      ok: number; error_code: string; finish_reason: string; attempts: number; reasoning_chars: number;
    }>(
      'SELECT ok, error_code, finish_reason, attempts, reasoning_chars FROM llm_calls ORDER BY created_at DESC LIMIT 1',
    )[0];
    expect(row).toMatchObject({
      ok: 0, error_code: 'llm_budget', finish_reason: 'length', attempts: 2,
    });
    expect(row.reasoning_chars).toBeGreaterThan(0);
  });

  it('length + 有内容：判定为截断，不把半截正文当成功', async () => {
    handler = () => reply(completion('这是一段被截断的正文', 'length'));
    await expect(call()).rejects.toMatchObject({ code: 'llm_truncated' });
    expect(requests).toHaveLength(2);
  });

  it('401 不重试，直接 llm_auth', async () => {
    handler = () => new Response('{"error":"invalid key"}', { status: 401 });
    await expect(call()).rejects.toMatchObject({ code: 'llm_auth' });
    expect(requests).toHaveLength(1);
  });

  it('content_filter 不重试，直接 llm_blocked', async () => {
    handler = () => reply(completion('', 'content_filter'));
    await expect(call()).rejects.toMatchObject({ code: 'llm_blocked' });
    expect(requests).toHaveLength(1);
  });

  it('空输出（stop）只重试一次', async () => {
    handler = () => reply(completion('', 'stop'));
    await expect(call()).rejects.toMatchObject({ code: 'llm_empty' });
    expect(requests).toHaveLength(2);
  });

  it('厂商拒绝更大的 max_tokens 时回落原预算再试', async () => {
    handler = () => {
      if (requests.length === 1) return reply(completion('', 'length'));
      if (requests.length === 2) return new Response('max_tokens is too large', { status: 400 });
      return reply(completion('正常正文', 'stop'));
    };
    const result = await call();
    expect(result.content).toBe('正常正文');
    expect(requests.map((body) => body.max_tokens)).toEqual([8192, 12288, 8192]);
  });

  it('预算不会超过 provider/全局上限', async () => {
    handler = () => reply(completion('正文', 'stop'));
    await callLlm({
      userId: 'u-budget', apiKey: 'sk-test-123456789', prompt: 'x', maxTokens: 999999, mock: () => 'm',
    });
    expect(requests[0].max_tokens).toBe(16384);
  });

  it('任务取消会中断在飞请求并抛 llm_cancelled', async () => {
    registerJob('job-cancel');
    handler = (_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });

    const pending = callLlm({
      userId: 'u-budget', apiKey: 'sk-test-123456789', prompt: 'x', maxTokens: 8192,
      jobId: 'job-cancel', mock: () => 'm',
    });
    setTimeout(() => markCancelled('job-cancel'), 20);

    await expect(pending).rejects.toMatchObject({ code: 'llm_cancelled' });
    expect(requests).toHaveLength(1);
  });
});
