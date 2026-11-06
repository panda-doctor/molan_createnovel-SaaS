import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/** M6：看板聚合、反馈处理、线索跟进与 CSV 导出。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-m6-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.ADMIN_LOGIN_RATE_MAX = '100';

const { createApp } = await import('../app');
const { __resetRateLimit } = await import('../rate-limit');
const { exec, now, one } = await import('../db');
const { hashPassword } = await import('../crypto');

let server: Server;
let baseUrl = '';

const PASSWORD = 'admin-password-123';
const ADMIN_HASH = hashPassword(PASSWORD);

interface ApiResult<T> { status: number; body: T; setCookie: string }
interface ProfileBody { profile: { id: string; role: string; mustChangePassword: boolean } }

interface DashboardBody {
  totals: {
    users: number; newUsers: number; books: number; chapters: number; words: number;
    needsReview: number; orders: number; paidOrders: number; jobsQueued: number;
    jobsRunning: number; jobsFailed: number; moderationBlocks: number;
    feedbackOpen: number; leadsNew: number; revenueCents?: number;
  };
  series: Array<{ date: string; newUsers: number; chapters: number; paidOrders?: number; revenueCents?: number }>;
}

interface FeedbackItem {
  id: string; status: string; handledBy: string | null; resolution: string | null; userEmail: string;
}

interface LeadItem {
  id: string; status: string; notes: string; email: string;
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
  exec('DELETE FROM moderation_logs');
  exec('DELETE FROM jobs');
  exec('DELETE FROM chapters');
  exec('DELETE FROM volumes');
  exec('DELETE FROM orders');
  exec('DELETE FROM billing_events');
  exec('DELETE FROM feedback');
  exec('DELETE FROM leads');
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

  const insertUser = `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, plan_expires_at, created_at)
    VALUES (?, ?, ?, ?, 'creator', 'active', NULL, NULL, NULL, ?)`;
  exec(insertUser, 'u-1', 'author@example.com', '作者', ADMIN_HASH, '2026-10-05T00:00:00.000Z');
  exec(insertUser, 'u-2', 'old@example.com', '老用户', ADMIN_HASH, '2026-09-01T00:00:00.000Z');

  exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES ('b-1', 'u-1', '测试书', '都市', 'fanqie', '测试', 30, 30, 2000, '2026-10-05T00:00:00.000Z', '2026-10-05T00:00:00.000Z')`,
  );
  exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, status, created_at, updated_at)
     VALUES ('c-1', 'b-1', 1, 1, '第一章', '', 1000, 'needs_review', '2026-10-06T00:00:00.000Z', '2026-10-06T00:00:00.000Z')`,
  );

  exec(
    `INSERT INTO orders (id, user_id, plan, period_months, amount_cents, channel, out_trade_no, status, paid_at, created_at, updated_at)
     VALUES ('o-1', 'u-1', 'creator', 1, 3900, 'wechat_native', 'OT-1', 'fulfilled', '2026-10-10T00:00:00.000Z', '2026-10-10T00:00:00.000Z', '2026-10-10T00:00:00.000Z')`,
  );
  exec(
    `INSERT INTO orders (id, user_id, plan, period_months, amount_cents, channel, out_trade_no, status, created_at, updated_at)
     VALUES ('o-2', 'u-1', 'studio', 3, 53700, 'wechat_native', 'OT-2', 'created', '2026-10-11T00:00:00.000Z', '2026-10-11T00:00:00.000Z')`,
  );

  const insertJob = `INSERT INTO jobs (id, user_id, book_id, type, volume_index, status, total, completed, failed, stage, message, failures, created_at, updated_at)
    VALUES (?, 'u-1', 'b-1', 'volume', ?, ?, 1, 0, 0, '', '', '[]', ?, ?)`;
  exec(insertJob, 'j-q', 1, 'queued', '2026-10-12T00:00:00.000Z', '2026-10-12T00:00:00.000Z');
  exec(insertJob, 'j-r', 2, 'running', '2026-10-12T00:00:00.000Z', '2026-10-12T00:00:00.000Z');
  exec(insertJob, 'j-f', 3, 'failed', '2026-10-12T00:00:00.000Z', '2026-10-12T00:00:00.000Z');

  exec(
    `INSERT INTO moderation_logs (id, user_id, chapter_id, job_id, scene, provider, decision, categories, text_hash, latency_ms, degraded, created_at)
     VALUES ('m-1', 'u-1', 'c-1', NULL, 'chapter_output', 'aliyun', 'block', '[]', 'h1', 1, 0, '2026-10-13T00:00:00.000Z')`,
  );
  exec(
    `INSERT INTO moderation_logs (id, user_id, chapter_id, job_id, scene, provider, decision, categories, text_hash, latency_ms, degraded, created_at)
     VALUES ('m-2', 'u-1', 'c-1', NULL, 'chapter_output', 'aliyun', 'review', '[]', 'h2', 1, 0, '2026-10-13T00:00:00.000Z')`,
  );

  exec(
    `INSERT INTO feedback (id, user_id, chapter_id, verdict, reason, status, resolution, created_at)
     VALUES ('f-1', 'u-1', 'c-1', 'useless', '节奏太慢', 'open', NULL, '2026-10-14T00:00:00.000Z')`,
  );
  exec(
    `INSERT INTO feedback (id, user_id, chapter_id, verdict, reason, status, resolution, created_at)
     VALUES ('f-2', 'u-1', 'c-1', 'useful', '很好', 'resolved', '已处理', '2026-10-14T00:00:00.000Z')`,
  );

  exec(
    `INSERT INTO leads (id, email, company, name, source, status, notes, created_at)
     VALUES ('l-1', 'new@example.com', '新公司', '张三', 'landing', 'new', '', '2026-10-15T00:00:00.000Z')`,
  );
  exec(
    `INSERT INTO leads (id, email, company, name, source, status, notes, created_at)
     VALUES ('l-2', 'done@example.com', '已转公司', '李四', 'landing', 'converted', '已签约', '2026-10-15T00:00:00.000Z')`,
  );
  exec(
    `INSERT INTO leads (id, email, company, name, source, status, notes, created_at)
     VALUES ('l-3', 'formula@example.com', '公式公司', '王五', 'landing', 'new', '=HYPERLINK("http://x")', '2026-10-15T00:00:00.000Z')`,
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

describe('数据看板', () => {
  it('ops 看数量指标但看不到收入；finance 可看收入与按日序列', async () => {
    const query = '?from=2026-10-01&to=2026-10-31';
    const ops = await login('ops@molan.app');
    const opsBody = await call<DashboardBody>('GET', `/api/admin/dashboard${query}`, { cookie: ops });
    expect(opsBody.status).toBe(200);
    expect(opsBody.body.totals).toMatchObject({
      users: 2, newUsers: 1, books: 1, chapters: 1, words: 1000, needsReview: 1,
      orders: 2, paidOrders: 1, jobsQueued: 1, jobsRunning: 1, jobsFailed: 1,
      moderationBlocks: 1, feedbackOpen: 1, leadsNew: 2,
    });
    expect(opsBody.body.totals.revenueCents).toBeUndefined();
    expect(opsBody.body.series).toHaveLength(31);
    expect(opsBody.body.series[0]).not.toHaveProperty('revenueCents');

    const finance = await login('finance@molan.app');
    const financeBody = await call<DashboardBody>('GET', `/api/admin/dashboard${query}`, { cookie: finance });
    expect(financeBody.body.totals.revenueCents).toBe(3900);
    expect(financeBody.body.series.find((row) => row.date === '2026-10-10')).toMatchObject({
      paidOrders: 1, revenueCents: 3900,
    });
  });

  it('开始时间晚于结束时间返回 400', async () => {
    const ops = await login('ops@molan.app');
    expect((await call('GET', '/api/admin/dashboard?from=2026-10-31&to=2026-10-01', { cookie: ops })).status).toBe(400);
  });
});

describe('质量反馈', () => {
  it('ops 列表按状态筛选；处理后写审计；财务无反馈权限', async () => {
    const ops = await login('ops@molan.app');
    const open = await call<{ items: FeedbackItem[]; total: number }>(
      'GET', '/api/admin/feedback?status=open', { cookie: ops },
    );
    expect(open.status).toBe(200);
    expect(open.body.total).toBe(1);
    expect(open.body.items[0]).toMatchObject({ id: 'f-1', userEmail: 'author@example.com' });

    const missingResolution = await call('PATCH', '/api/admin/feedback/f-1', {
      cookie: ops, body: { status: 'resolved', reason: '处理反馈' },
    });
    expect(missingResolution.status).toBe(400);

    const patched = await call<{ ok: boolean; status: string; resolution: string }>(
      'PATCH', '/api/admin/feedback/f-1', {
        cookie: ops,
        body: { status: 'resolved', resolution: '已调整节奏', reason: '处理反馈' },
      },
    );
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ status: 'resolved', resolution: '已调整节奏' });

    const audit = one<{ action: string; target_type: string; target_id: string; reason: string }>(
      `SELECT action, target_type, target_id, reason FROM admin_audit_logs WHERE action = 'feedback.update'`,
    );
    expect(audit).toMatchObject({
      action: 'feedback.update', target_type: 'feedback', target_id: 'f-1', reason: '处理反馈',
    });

    const support = await login('support@molan.app');
    expect((await call('GET', '/api/admin/feedback', { cookie: support })).status).toBe(200);
    const finance = await login('finance@molan.app');
    expect((await call('GET', '/api/admin/feedback', { cookie: finance })).status).toBe(403);
  });
});

describe('企业线索', () => {
  it('ops 可跟进并写审计；support 只读；CSV 导出含防公式注入前缀', async () => {
    const ops = await login('ops@molan.app');
    const list = await call<{ items: LeadItem[]; total: number }>('GET', '/api/admin/leads?status=new', { cookie: ops });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);

    const patched = await call<{ ok: boolean; status: string; notes: string }>(
      'PATCH', '/api/admin/leads/l-1', {
        cookie: ops,
        body: { status: 'contacted', notes: '已电话沟通', reason: '首次跟进' },
      },
    );
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ status: 'contacted', notes: '已电话沟通' });

    const audit = one<{ action: string; target_type: string; target_id: string; reason: string }>(
      `SELECT action, target_type, target_id, reason FROM admin_audit_logs WHERE action = 'lead.update'`,
    );
    expect(audit).toMatchObject({
      action: 'lead.update', target_type: 'lead', target_id: 'l-1', reason: '首次跟进',
    });

    const support = await login('support@molan.app');
    expect((await call('GET', '/api/admin/leads', { cookie: support })).status).toBe(200);
    expect((await call('PATCH', '/api/admin/leads/l-1', {
      cookie: support, body: { status: 'converted', reason: '客服尝试改' },
    })).status).toBe(403);

    const csv = await fetch(`${baseUrl}/api/admin/leads/export?status=new`, {
      headers: { Cookie: ops },
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = await csv.text();
    expect(text).toContain('formula@example.com');
    expect(text).toContain("'=HYPERLINK");
    expect(text).not.toContain('new@example.com');
  });
});