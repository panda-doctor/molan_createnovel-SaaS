import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * DeepSeek Flash 默认开启思考模式，会和正文抢 max_tokens。
 * 这里锁定：生成请求默认关闭思考、非思考模型不发参数、代理不认识参数时自动降级。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-llm-thinking-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { exec, one } = await import('./db');
const { callLlm } = await import('./llm');
const { shouldDisableThinking } = await import('./llm-providers');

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

function reply(content: string): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 20 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function call(): ReturnType<typeof callLlm> {
  return callLlm({
    userId: 'u-thinking',
    apiKey: 'sk-test-123456789',
    prompt: '写一章正文',
    maxTokens: 8192,
    mock: () => 'mock',
  });
}

beforeAll(() => {
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, created_at)
     VALUES ('u-thinking', 'thinking@example.com', '思考测试', 'hash', 'creator', 'active', '13900000021', ?)`,
    '2026-01-01T00:00:00.000Z',
  );
  exec(
    `INSERT INTO api_keys (user_id, cipher, last4, provider, model, status, updated_at)
     VALUES ('u-thinking', 'cipher', '1234', 'deepseek', 'deepseek-flash', 'active', ?)`,
    '2026-01-01T00:00:00.000Z',
  );
});

afterEach(() => {
  requests = [];
  handler = async () => {
    throw new Error('handler not set');
  };
});

afterAll(() => {
  vi.unstubAllGlobals();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('DeepSeek 思考模式', () => {
  it('pure helper：只对 flash/v4-pro 且非 reasoner 生效', () => {
    expect(shouldDisableThinking('deepseek', 'deepseek-flash', 'off')).toBe(true);
    expect(shouldDisableThinking('deepseek', 'deepseek-v4-pro', 'off')).toBe(true);
    expect(shouldDisableThinking('deepseek', 'deepseek-chat', 'off')).toBe(false);
    expect(shouldDisableThinking('deepseek', 'deepseek-reasoner', 'off')).toBe(false);
    expect(shouldDisableThinking('siliconflow', 'deepseek-flash', 'off')).toBe(false);
    expect(shouldDisableThinking('deepseek', 'deepseek-flash', 'on')).toBe(false);
  });

  it('deepseek-flash 默认请求带 thinking disabled', async () => {
    handler = () => reply('正文内容');
    const result = await call();
    expect(result.content).toBe('正文内容');
    expect(requests).toHaveLength(1);
    expect(requests[0].thinking).toEqual({ type: 'disabled' });

    const row = one<{ reasoning_chars: number; ok: number }>(
      'SELECT reasoning_chars, ok FROM llm_calls ORDER BY created_at DESC LIMIT 1',
    );
    expect(row).toMatchObject({ ok: 1, reasoning_chars: 0 });
  });

  it('deepseek-chat / deepseek-reasoner 不发 thinking 参数', async () => {
    exec("UPDATE api_keys SET model = 'deepseek-chat' WHERE user_id = 'u-thinking'");
    handler = () => reply('正文');
    await call();
    expect(requests[0].thinking).toBeUndefined();

    requests = [];
    exec("UPDATE api_keys SET model = 'deepseek-reasoner' WHERE user_id = 'u-thinking'");
    await call();
    expect(requests[0].thinking).toBeUndefined();

    exec("UPDATE api_keys SET model = 'deepseek-flash' WHERE user_id = 'u-thinking'");
  });

  it('代理不识别 thinking 参数时去掉参数重试一次', async () => {
    let attempt = 0;
    handler = () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response('{"error":"unknown field thinking"}', { status: 400 });
      }
      return reply('重试成功');
    };

    const result = await call();
    expect(result.content).toBe('重试成功');
    expect(requests).toHaveLength(2);
    expect(requests[0].thinking).toEqual({ type: 'disabled' });
    expect(requests[1].thinking).toBeUndefined();
  });
});
