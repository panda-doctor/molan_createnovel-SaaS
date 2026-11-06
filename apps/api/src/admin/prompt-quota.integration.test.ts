import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * M5 后台提示词（只读+激活）与补额度（增量授予）验收。
 * 提示词内容仍由 CLI 写入；后台只激活历史版本，不能在线改正文。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-m5-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.ADMIN_LOGIN_RATE_MAX = '100';

const { createApp } = await import('../app');
const { __resetRateLimit } = await import('../rate-limit');
const { exec, now, one } = await import('../db');
const { hashPassword } = await import('../crypto');
const { saveSegment } = await import('../prompt-store');

let server: Server;
let baseUrl = '';

const PASSWORD = 'admin-password-123';
const ADMIN_HASH = hashPassword(PASSWORD);

interface ApiResult<T> { status: number; body: T; setCookie: string }
interface ProfileBody { profile: { id: string; role: string; mustChangePassword: boolean } }

interface PromptItem {
  key: string;
  activeVersion: number | null;
  chars: number;
  versionCount: number;
  overridden: boolean;
}

interface PromptDetail {
  key: string;
  activeVersion: number | null;
  defaultBody: string;
  versions: Array<{ version: number; chars: number; isActive: boolean; body: string }>;
}

interface QuotaState { limit: number | null; used: number; remaining: number | null }
interface UserDetail {
  id: string;
  bookList: Array<{
    id: string;
    title: string;
    quota: QuotaState;
  }>;
}

async function call<T>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown } = {},
): Promise<ApiResult<T>> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(options.cookie ? { Cookie: options.cookie } : {}) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const setCookie = response.headers.getSetCookie?.()[0] ?? '';
  return { status: response.status, body: (await response.json()) as T, setCookie };
}

const cookieOf = (setCookie: string): string => setCookie.split(';')[0] ?? '';

async function login(email: string): Promise<string> {
  const result = await call<ProfileBody>('POST', '/api/admin/auth/login', {
    body: { email, password: PASSWORD },
  });
  return cookieOf(result.setCookie);
}

function seed(): void {
  __resetRateLimit();
  exec('DELETE FROM quota_grants');
  exec('DELETE FROM prompt_segments');
  exec('DELETE FROM books');
  exec('DELETE FROM admin_audit_logs');
  exec('DELETE FROM admin_users');
  exec('DELETE FROM users');

  for (const [id, email, role] of [
    ['adm-root', 'root@molan.app', 'super_admin'],
    ['adm-ops', 'ops@molan.app', 'ops'],
    ['adm-support', 'support@molan.app', 'support'],
    ['adm-finance', 'finance@molan.app', 'finance'],
  ] as const) {
    exec(
      `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, must_change_password, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', 0, 0, NULL, ?)`,
      id, email, email.split('@')[0], ADMIN_HASH, role, now(),
    );
  }

  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, plan_expires_at, created_at)
     VALUES ('u-1', 'author@example.com', '作者', ?, 'creator', 'active', NULL, NULL, NULL, ?)`,
    ADMIN_HASH, now(),
  );
  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES ('b-1', 'u-1', '测试书', '都市', 'fanqie', '测试', 30, 30, 2000, ?, ?)`,
    now(), now(),
  );
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

beforeEach(seed);

describe('提示词管理', () => {
  it('ops 可列版本、读明文、激活历史版本；support 无权限；白名单外 404', async () => {
    saveSegment('summary.spec', '第一版摘要规范', { actor: 'cli', note: 'v1' });
    saveSegment('summary.spec', '第二版摘要规范', { actor: 'cli', note: 'v2' });

    const ops = await login('ops@molan.app');
    const list = await call<{ items: PromptItem[] }>('GET', '/api/admin/prompts', { cookie: ops });
    expect(list.status).toBe(200);
    const item = list.body.items.find((entry) => entry.key === 'summary.spec');
    expect(item).toMatchObject({ activeVersion: 2, versionCount: 2, overridden: true });

    const detail = await call<PromptDetail>('GET', '/api/admin/prompts/summary.spec', { cookie: ops });
    expect(detail.status).toBe(200);
    expect(detail.body.defaultBody.length).toBeGreaterThan(0);
    expect(detail.body.versions).toHaveLength(2);
    expect(detail.body.versions.find((version) => version.isActive)?.body).toBe('第二版摘要规范');

    const activated = await call<{ ok: boolean; activeVersion: number }>(
      'POST', '/api/admin/prompts/summary.spec/activate',
      { cookie: ops, body: { version: 1, reason: '回滚到第一版' } },
    );
    expect(activated.status).toBe(200);
    expect(activated.body.activeVersion).toBe(1);

    const after = await call<PromptDetail>('GET', '/api/admin/prompts/summary.spec', { cookie: ops });
    expect(after.body.activeVersion).toBe(1);

    const audit = one<{ action: string; target_type: string; target_id: string; reason: string }>(
      `SELECT action, target_type, target_id, reason
       FROM admin_audit_logs WHERE action = 'prompt.activate'`,
    );
    expect(audit).toMatchObject({
      action: 'prompt.activate',
      target_type: 'prompt',
      target_id: 'summary.spec',
      reason: '回滚到第一版',
    });

    const support = await login('support@molan.app');
    expect((await call('GET', '/api/admin/prompts', { cookie: support })).status).toBe(403);
    expect((await call('POST', '/api/admin/prompts/summary.spec/activate', {
      cookie: support, body: { version: 1 },
    })).status).toBe(403);

    expect((await call('GET', '/api/admin/prompts/no.such.key', { cookie: ops })).status).toBe(404);
  });
});

describe('补额度', () => {
  it('ops 可给用户的书补今日额度，quota 立即增加并写审计；财务/客服 403', async () => {
    const ops = await login('ops@molan.app');

    const before = await call<UserDetail>('GET', '/api/admin/users/u-1', { cookie: ops });
    expect(before.status).toBe(200);
    expect(before.body.bookList).toHaveLength(1);
    expect(before.body.bookList[0].quota).toEqual({ limit: 4, used: 0, remaining: 4 });

    const granted = await call<{ ok: boolean; chapters: number; quota: QuotaState }>(
      'POST', '/api/admin/users/u-1/quota-grants', {
        cookie: ops,
        body: { bookId: 'b-1', chapters: 2, reason: '故障补偿' },
      },
    );
    expect(granted.status).toBe(200);
    expect(granted.body.chapters).toBe(2);
    expect(granted.body.quota).toEqual({ limit: 6, used: 0, remaining: 6 });

    const after = await call<UserDetail>('GET', '/api/admin/users/u-1', { cookie: ops });
    expect(after.body.bookList[0].quota).toEqual({ limit: 6, used: 0, remaining: 6 });

    expect(one<{ n: number }>('SELECT COUNT(*) AS n FROM quota_grants')?.n).toBe(1);
    const audit = one<{ reason: string; before_json: string; after_json: string }>(
      `SELECT reason, before_json, after_json FROM admin_audit_logs WHERE action = 'user.quota.grant'`,
    );
    expect(audit?.reason).toBe('故障补偿');
    expect(JSON.parse(audit?.before_json ?? 'null')).toMatchObject({ bookId: 'b-1' });
    expect(JSON.parse(audit?.after_json ?? 'null')).toMatchObject({ bookId: 'b-1', chapters: 2 });

    for (const email of ['finance@molan.app', 'support@molan.app']) {
      const cookie = await login(email);
      expect((await call('POST', '/api/admin/users/u-1/quota-grants', {
        cookie, body: { bookId: 'b-1', chapters: 2, reason: '越权补偿' },
      })).status).toBe(403);
    }
  });

  it('参数与归属校验：0 章 400、别人的书 404、用户不存在 404', async () => {
    const ops = await login('ops@molan.app');
    expect((await call('POST', '/api/admin/users/u-1/quota-grants', {
      cookie: ops, body: { bookId: 'b-1', chapters: 0, reason: '零章' },
    })).status).toBe(400);
    expect((await call('POST', '/api/admin/users/u-1/quota-grants', {
      cookie: ops, body: { bookId: 'b-nope', chapters: 1, reason: '不存在' },
    })).status).toBe(404);
    expect((await call('POST', '/api/admin/users/u-nope/quota-grants', {
      cookie: ops, body: { bookId: 'b-1', chapters: 1, reason: '用户不存在' },
    })).status).toBe(404);
  });
});