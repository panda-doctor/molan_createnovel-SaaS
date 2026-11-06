import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** P0-A：多厂商 Key 的保存、模型更新、兼容旧客户端与测试连接。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-credentials-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { one } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
const upstreamCalls: Array<{ url: string; authorization: string; body: Record<string, unknown> }> = [];
const modelCalls: Array<{ url: string; authorization: string }> = [];
let upstreamStatus = 200;

const realFetch = globalThis.fetch;
type FetchInput = Parameters<typeof fetch>[0];
vi.stubGlobal('fetch', async (input: FetchInput, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === 'https://api.siliconflow.cn/v1/models') {
    const headers = new Headers(init?.headers);
    modelCalls.push({ url, authorization: headers.get('authorization') ?? '' });
    return new Response(JSON.stringify({
      data: [
        { id: 'Qwen/Qwen2.5-72B-Instruct' },
        { id: 'Qwen/Qwen2.5-32B-Instruct' },
        { id: 'deepseek-ai/DeepSeek-V3' },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.startsWith('https://api.siliconflow.cn/')) {
    const headers = new Headers(init?.headers);
    upstreamCalls.push({
      url,
      authorization: headers.get('authorization') ?? '',
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
    });
    if (upstreamStatus !== 200) {
      return new Response('mock upstream failure', { status: upstreamStatus });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(input, init);
});

interface CallResult<T> { status: number; body: T }

async function call<T>(path: string, init: RequestInit = {}): Promise<CallResult<T>> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  return {
    status: response.status,
    body: (type.includes('application/json') ? await response.json() : await response.text()) as T,
  };
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  __resetRateLimit();
  const registered = await call<{ id: string }>('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'providers@example.com', password: 'password123', name: '多厂商作者', phone: '13900000009',
    }),
  });
  expect(registered.status).toBe(201);
});

afterEach(() => {
  upstreamStatus = 200;
  upstreamCalls.length = 0;
  modelCalls.length = 0;
  __resetRateLimit();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('厂商目录', () => {
  it('只返回国内厂商，且不包含 Key/Cipher', async () => {
    const result = await call<{ providers: Array<Record<string, unknown>> }>('/credentials/providers');
    expect(result.status).toBe(200);
    expect(result.body.providers.map((provider) => provider.id))
      .toEqual(['deepseek', 'siliconflow', 'moonshot', 'zhipu', 'dashscope']);
    expect(JSON.stringify(result.body)).not.toContain('cipher');
    expect(JSON.stringify(result.body)).not.toContain('apiKey');
  });
});

describe('保存与更新 Key', () => {
  it('保存硅基流动 Key 后 /me 返回厂商/模型，数据库不存明文', async () => {
    const saved = await call<{ keyMasked: string; provider: string; model: string; keyRotated: boolean }>(
      '/credentials', {
        method: 'PUT',
        body: JSON.stringify({
          key: 'sk-siliconflow-test-123456',
          provider: 'siliconflow',
          model: 'Qwen/Qwen2.5-72B-Instruct',
        }),
      },
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      provider: 'siliconflow',
      model: 'Qwen/Qwen2.5-72B-Instruct',
      keyRotated: true,
    });

    const me = await call<{
      hasKey: boolean; keyProvider: string; keyProviderLabel: string; keyModel: string; keyMasked: string;
    }>('/auth/me');
    expect(me.body).toMatchObject({
      hasKey: true,
      keyProvider: 'siliconflow',
      keyProviderLabel: '硅基流动',
      keyModel: 'Qwen/Qwen2.5-72B-Instruct',
    });
    expect(JSON.stringify(me.body)).not.toContain('sk-siliconflow-test-123456');

    const row = one<{ cipher: string; provider: string; model: string }>(
      'SELECT cipher, provider, model FROM api_keys WHERE user_id = (SELECT id FROM users WHERE email = ?)',
      'providers@example.com',
    );
    expect(row?.cipher).not.toContain('sk-siliconflow-test-123456');
    expect(row).toMatchObject({ provider: 'siliconflow', model: 'Qwen/Qwen2.5-72B-Instruct' });
  });

  it('未知厂商 400；切换厂商不带 Key 400', async () => {
    const unknown = await call<{ error: string }>('/credentials', {
      method: 'PUT',
      body: JSON.stringify({ key: 'sk-unknown-test-123456', provider: 'openai' }),
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('unknown_provider');

    const switched = await call<{ error: string }>('/credentials', {
      method: 'PUT',
      body: JSON.stringify({ provider: 'moonshot', model: 'moonshot-v1-8k' }),
    });
    expect(switched.status).toBe(400);
    expect(switched.body.error).toBe('key_required_for_provider');
  });

  it('同厂商只改模型不重填 Key；Key-only 更新保留厂商与模型', async () => {
    const modelOnly = await call<{ keyRotated: boolean; provider: string; model: string }>('/credentials', {
      method: 'PUT',
      body: JSON.stringify({ provider: 'siliconflow', model: 'Qwen/Qwen2.5-32B-Instruct' }),
    });
    expect(modelOnly.status).toBe(200);
    expect(modelOnly.body).toMatchObject({
      keyRotated: false,
      provider: 'siliconflow',
      model: 'Qwen/Qwen2.5-32B-Instruct',
    });

    const keyOnly = await call<{ keyRotated: boolean; provider: string; model: string }>('/credentials', {
      method: 'PUT',
      body: JSON.stringify({ key: 'sk-siliconflow-rotated-123456' }),
    });
    expect(keyOnly.status).toBe(200);
    expect(keyOnly.body).toMatchObject({
      keyRotated: true,
      provider: 'siliconflow',
      model: 'Qwen/Qwen2.5-32B-Instruct',
    });
  });

  it('用已保存 Key 获取厂商模型并自动推荐默认模型', async () => {
    const result = await call<{
      provider: string; models: Array<{ id: string }>; recommended: string;
    }>('/credentials/models', {
      method: 'POST',
      body: JSON.stringify({ provider: 'siliconflow' }),
    });
    expect(result.status).toBe(200);
    expect(result.body.provider).toBe('siliconflow');
    expect(result.body.models.map((item) => item.id)).toEqual([
      'Qwen/Qwen2.5-72B-Instruct',
      'Qwen/Qwen2.5-32B-Instruct',
      'deepseek-ai/DeepSeek-V3',
    ]);
    expect(result.body.recommended).toBe('Qwen/Qwen2.5-32B-Instruct');
    expect(modelCalls).toHaveLength(1);
    expect(modelCalls[0].url).toBe('https://api.siliconflow.cn/v1/models');
    expect(modelCalls[0].authorization).toContain('sk-siliconflow-rotated-123456');
  });

  it('测试连接打到所选厂商与模型，使用 Bearer Key', async () => {
    const result = await call<{ provider: string; providerLabel: string; model: string }>(
      '/credentials/test', { method: 'POST' },
    );
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      provider: 'siliconflow',
      providerLabel: '硅基流动',
      model: 'Qwen/Qwen2.5-32B-Instruct',
    });
    expect(upstreamCalls).toHaveLength(1);
    expect(upstreamCalls[0].url).toBe('https://api.siliconflow.cn/v1/chat/completions');
    expect(upstreamCalls[0].authorization).toContain('sk-siliconflow-rotated-123456');
    expect(upstreamCalls[0].body.model).toBe('Qwen/Qwen2.5-32B-Instruct');
  });

  it('上游失败返回厂商名且不泄露 Key', async () => {
    upstreamStatus = 401;
    const result = await call<{ error: string; message: string }>('/credentials/test', { method: 'POST' });
    expect(result.status).toBe(400);
    expect(result.body.error).toBe('upstream_error');
    expect(result.body.message).toContain('硅基流动');
    expect(result.body.message).not.toContain('sk-siliconflow-rotated-123456');
  });

  it('撤销后 hasKey=false', async () => {
    const revoked = await call('/credentials', { method: 'DELETE' });
    expect(revoked.status).toBe(200);
    const me = await call<{ hasKey: boolean }>('/auth/me');
    expect(me.body.hasKey).toBe(false);
  });
});