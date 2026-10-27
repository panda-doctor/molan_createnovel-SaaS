import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * 健康检查必须能发现「库不可写」。
 *
 * 背景：改造前只做 `SELECT 1`（只读探测），文件系统只读或磁盘写满时它照样成功——
 * 而这两类恰恰是最该被健康检查抓到的故障。现在加了幂等的真实写入探测，
 * 这里用 `PRAGMA query_only` 模拟同一类故障，锁定「只读时必须 503」。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-health-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const { createApp } = await import('./app');
const { exec } = await import('./db');

let server: Server;
let baseUrl = '';

async function health(): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api/health`);
  return { status: response.status, body: await response.json() };
}

beforeAll(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${(typeof address === 'object' && address ? address.port : 0)}`;
});

afterAll(async () => {
  exec('PRAGMA query_only = OFF');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('健康检查', () => {
  it('库可读可写时返回 200，并给出写探测与磁盘剩余', async () => {
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.checks.db).toBe('ok');
    expect(body.checks.dbWrite).toBe('ok');
    // 磁盘剩余拿不到时为 null（不据此判失败），拿到时应为正数
    if (body.checks.diskFreeMb !== null) expect(body.checks.diskFreeMb).toBeGreaterThan(0);
  });

  it('库不可写时返回 503 —— 只读探测发现不了这类故障', async () => {
    // 与只读文件系统、磁盘写满等价的表现：读仍然成功，写失败
    exec('PRAGMA query_only = ON');
    const { status, body } = await health();

    expect(status).toBe(503);
    expect(body.ok).toBe(false);
    // 关键：读探测依然是 ok —— 说明只靠 SELECT 1 会误报健康
    expect(body.checks.db).toBe('ok');
    expect(body.checks.dbWrite).toBe('error');

    exec('PRAGMA query_only = OFF');
  });

  it('恢复可写后立刻回到 200', async () => {
    exec('PRAGMA query_only = OFF');
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.checks.dbWrite).toBe('ok');
  });
});