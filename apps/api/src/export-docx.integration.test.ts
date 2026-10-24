import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * DOCX 导出验收：
 * - 返回合法的 zip（PK 头）与 Word MIME
 * - document.xml 含封面声明与章节标题
 * - core.xml 核心属性含机器可读 AI 标识
 * - TXT 导出保持可用（不回归）
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-docx-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.MODERATION_PROVIDER = 'keyword';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec } = await import('./db');

let server: Server;
let baseUrl = '';
let cookie = '';
let bookId = '';

async function call(path: string, init: RequestInit = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${baseUrl}/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) },
  });
  const setCookie = response.headers.getSetCookie?.() ?? [];
  if (setCookie.length > 0) cookie = setCookie[0].split(';')[0];
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('application/json') ? await response.json() : await response.arrayBuffer();
  return { status: response.status, body, headers: response.headers };
}

async function waitJob(jobId: string, timeoutMs = 20_000): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { body } = await call(`/jobs/${jobId}`);
    if (body.status === 'succeeded' || body.status === 'failed') return body;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`任务未在 ${timeoutMs}ms 内结束：${jobId}`);
}

/** 读取 docx 内部单个 XML：本地文件头 + deflate 解压，避免引入额外依赖。 */
function readZipEntry(buffer: Buffer, target: string): string | null {
  let offset = 0;
  while (offset < buffer.length - 4) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) {
      offset += 1;
      continue;
    }
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    if (name === target) {
      const data = buffer.subarray(start, start + compressedSize);
      return method === 0 ? data.toString('utf8') : inflateRawSync(data).toString('utf8');
    }
    offset = start + compressedSize;
  }
  return null;
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email: 'docx@example.com', password: 'password123', name: '导出测试', phone: '13922229903' }),
  });
  expect(registered.status).toBe(201);
  exec("UPDATE users SET plan = 'creator', trial_ends_at = NULL WHERE email = 'docx@example.com'");

  const created = await call('/books', {
    method: 'POST',
    body: JSON.stringify({
      title: 'DOCX 导出测试书',
      genre: '悬疑',
      platform: 'fanqie',
      topic: '旧城区连环失窃案背后隐藏着一份被篡改的城市档案',
      totalChapters: 10,
      volumeSize: 5,
      wordsPerChapter: 1800,
    }),
  });
  expect(created.status).toBe(201);
  bookId = created.body.id;

  const planned = await call(`/books/${bookId}/plan?sync=1`, { method: 'POST' });
  expect(planned.status).toBe(200);
  const generated = await call(`/books/${bookId}/generate-next`, { method: 'POST' });
  expect(generated.status).toBe(202);
  expect((await waitJob(generated.body.jobId)).status).toBe('succeeded');
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

describe('DOCX 导出', () => {
  it('返回合法 zip、封面声明与核心属性标识', async () => {
    __resetRateLimit();
    const res = await call(`/books/${bookId}/export?format=docx`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('wordprocessingml.document');
    expect(res.headers.get('x-aigc-label-version')).toBe('aigc-v1');

    const buffer = Buffer.from(res.body as ArrayBuffer);
    expect(buffer.readUInt32LE(0)).toBe(0x04034b50);
    expect(buffer.toString('latin1')).toContain('word/document.xml');

    const documentXml = readZipEntry(buffer, 'word/document.xml');
    expect(documentXml).toContain('DOCX 导出测试书');
    expect(documentXml).toContain('本作品由 AI 辅助生成');
    expect(documentXml).toContain('第1章');

    const coreXml = readZipEntry(buffer, 'docProps/core.xml');
    expect(coreXml).toContain('AIGC-LABEL:aigc-v1');
  });

  it('TXT 导出保持可用并包含标识', async () => {
    __resetRateLimit();
    const res = await call(`/books/${bookId}/export?format=txt`);
    expect(res.status).toBe(200);
    const text = Buffer.from(res.body as ArrayBuffer).toString('utf8');
    expect(text).toContain('【AI 生成声明】');
    expect(text).toContain('DOCX 导出测试书');
  });
});
