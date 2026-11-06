import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** P0-A：callLlm 必须按用户选择的厂商地址与模型发请求，并记录真实模型。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-llm-target-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, one } = await import('./db');
const { callLlm } = await import('./llm');

const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
const realFetch = globalThis.fetch;
type FetchInput = Parameters<typeof fetch>[0];
vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('https://api.siliconflow.cn/')) {
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return new Response(JSON.stringify({ choices: [{ message: { content: '真实模型输出' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return realFetch(input, init);
});

beforeAll(() => {
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, created_at)
     VALUES ('u-llm', 'llm@example.com', 'LLM 作者', 'hash', 'trial', 'active', '13900000010', NULL, ?)`,
    '2026-01-01T00:00:00.000Z',
  );
  exec(
    `INSERT INTO api_keys (user_id, cipher, last4, provider, model, status, updated_at)
     VALUES ('u-llm', 'cipher', '1234', 'siliconflow', 'Qwen/Qwen2.5-72B-Instruct', 'active', ?)`,
    '2026-01-01T00:00:00.000Z',
  );
});

afterEach(() => {
  calls.length = 0;
});

afterAll(() => {
  vi.unstubAllGlobals();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('callLlm 厂商路由', () => {
  it('使用用户选择的厂商地址与模型，并把真实模型写入 llm_calls', async () => {
    const result = await callLlm({
      userId: 'u-llm',
      apiKey: 'sk-llm-test-123456',
      prompt: 'ping',
      json: true,
      mock: () => 'mock',
    });

    expect(result).toMatchObject({ mock: false, model: 'Qwen/Qwen2.5-72B-Instruct' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.siliconflow.cn/v1/chat/completions');
    expect(calls[0].body).toMatchObject({
      model: 'Qwen/Qwen2.5-72B-Instruct',
      response_format: { type: 'json_object' },
    });

    const row = one<{ model: string; ok: number }>('SELECT model, ok FROM llm_calls ORDER BY created_at DESC LIMIT 1');
    expect(row).toMatchObject({ model: 'Qwen/Qwen2.5-72B-Instruct', ok: 1 });
  });

  it('未绑定 Key 时仍走 mock，不请求厂商', async () => {
    const result = await callLlm({
      userId: 'u-llm',
      prompt: 'ping',
      mock: () => '演示输出',
    });
    expect(result).toMatchObject({ content: '演示输出', mock: true, model: 'mock' });
    expect(calls).toHaveLength(0);
  });
});