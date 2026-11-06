import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 后台订单只读验收：权限、筛选、分页、详情事件，以及"不泄露支付凭据/回调原文"。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-admin-orders-'));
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

interface ProfileBody {
  profile: { id: string; email: string; role: string; mustChangePassword: boolean };
}
interface ApiResult<T> { status: number; body: T; setCookie: string }
interface OrderItem {
  id: string;
  outTradeNo: string;
  userId: string;
  userName: string;
  userEmail: string;
  plan: string;
  periodMonths: number;
  amountCents: number;
  channel: string;
  status: string;
  refundStatus?: string;
  refundAmountCents?: number | null;
  refundReason?: string | null;
  refundedAt?: string | null;
  refundId?: string | null;
  transactionId: string | null;
  paidAt: string | null;
  createdAt: string;
  /** 绝不能出现在后台响应里 */
  codeUrl?: string;
  code_url?: string;
  payload?: unknown;
}
interface OrderDetail extends OrderItem {
  events: Array<{ id: string; event: string; createdAt: string; payload?: unknown }>;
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
  exec('DELETE FROM billing_events');
  exec('DELETE FROM orders');
  exec('DELETE FROM admin_audit_logs');
  exec('DELETE FROM admin_users');
  exec('DELETE FROM users');

  for (const [id, email, role] of [
    ['adm-root', 'root@molan.app', 'super_admin'],
    ['adm-finance', 'finance@molan.app', 'finance'],
    ['adm-support', 'support@molan.app', 'support'],
    ['adm-ops', 'ops@molan.app', 'ops'],
  ] as const) {
    exec(
      `INSERT INTO admin_users (id, email, name, password_hash, role, status, session_epoch, must_change_password, last_login_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', 0, 0, NULL, ?)`,
      id, email, email.split('@')[0], ADMIN_HASH, role, now(),
    );
  }

  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, plan_expires_at, created_at)
     VALUES ('u-alice', 'alice@example.com', '爱丽丝', ?, 'creator', 'active', NULL, NULL, '2027-01-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
    ADMIN_HASH,
  );
  exec(
    `INSERT INTO users (id, email, name, password_hash, plan, status, phone, trial_ends_at, plan_expires_at, created_at)
     VALUES ('u-bob', 'bob@example.com', '鲍勃', ?, 'studio', 'active', NULL, NULL, NULL, '2026-10-02T00:00:00.000Z')`,
    ADMIN_HASH,
  );

  const insertOrder = `INSERT INTO orders
    (id, user_id, plan, period_months, amount_cents, channel, out_trade_no, transaction_id, status, code_url, paid_at, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'wechat_native', ?, ?, ?, NULL, ?, NULL, ?, ?)`;
  exec(insertOrder, 'o-paid', 'u-alice', 'creator', 1, 3900, 'OT-ALICE-PAID', 'TX-ALICE-PAID', 'paid',
    '2026-10-20T10:00:00.000Z', '2026-10-20T09:00:00.000Z', '2026-10-20T09:00:00.000Z');
  exec(insertOrder, 'o-created', 'u-alice', 'studio', 3, 53700, 'OT-ALICE-CREATED', null, 'created',
    null, '2026-10-21T09:00:00.000Z', '2026-10-21T09:00:00.000Z');
  exec(insertOrder, 'o-fulfilled', 'u-bob', 'creator', 12, 35800, 'OT-BOB-FULFILLED', 'TX-BOB-FULFILLED', 'fulfilled',
    '2026-10-18T10:00:00.000Z', '2026-10-18T09:00:00.000Z', '2026-10-18T09:00:00.000Z');

  exec(
    `INSERT INTO billing_events (id, order_id, user_id, event, payload, created_at)
     VALUES ('be-1', 'o-paid', 'u-alice', 'order.paid', '{"secret":"should-not-leak"}', '2026-10-20T09:01:00.000Z')`,
  );
  exec(
    `INSERT INTO billing_events (id, order_id, user_id, event, payload, created_at)
     VALUES ('be-2', 'o-paid', 'u-alice', 'order.fulfilled', '{"raw":"callback"}', '2026-10-20T09:02:00.000Z')`,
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

describe('订单列表', () => {
  it('finance 可读；返回订单与用户信息，但不含 code_url / payload', async () => {
    const cookie = await login('finance@molan.app');
    const result = await call<{ items: OrderItem[]; total: number }>('GET', '/api/admin/orders', { cookie });

    expect(result.status).toBe(200);
    expect(result.body.total).toBe(3);
    expect(result.body.items[0]).toMatchObject({
      id: 'o-created', userId: 'u-alice', userEmail: 'alice@example.com', plan: 'studio', status: 'created',
    });
    const raw = JSON.stringify(result.body);
    expect(raw).not.toContain('code_url');
    expect(raw).not.toContain('callback');
    expect(raw).not.toContain('secret');
  });

  it('支持 status / q / userId / 分页过滤', async () => {
    const cookie = await login('finance@molan.app');

    const paid = await call<{ items: OrderItem[]; total: number }>('GET', '/api/admin/orders?status=paid', { cookie });
    expect(paid.body.total).toBe(1);
    expect(paid.body.items[0].id).toBe('o-paid');

    const alice = await call<{ items: OrderItem[]; total: number }>('GET', '/api/admin/orders?q=alice', { cookie });
    expect(alice.body.total).toBe(2);

    const bob = await call<{ items: OrderItem[]; total: number }>('GET', '/api/admin/orders?userId=u-bob', { cookie });
    expect(bob.body.total).toBe(1);

    const paged = await call<{ items: OrderItem[]; total: number; page: number }>(
      'GET', '/api/admin/orders?page=1&pageSize=2', { cookie },
    );
    expect(paged.body.total).toBe(3);
    expect(paged.body.items).toHaveLength(2);
  });

  it('support 可读；ops 无 order:read 返回 403', async () => {
    const support = await login('support@molan.app');
    expect((await call('GET', '/api/admin/orders', { cookie: support })).status).toBe(200);

    const ops = await login('ops@molan.app');
    expect((await call('GET', '/api/admin/orders', { cookie: ops })).status).toBe(403);
  });
});

describe('订单详情', () => {
  it('返回订单 + 计费事件，但不返回 payload 与 code_url；不存在 404', async () => {
    const cookie = await login('finance@molan.app');
    const result = await call<OrderDetail>('GET', '/api/admin/orders/o-paid', { cookie });

    expect(result.status).toBe(200);
    expect(result.body.events.map((event) => event.event)).toEqual(['order.paid', 'order.fulfilled']);
    const raw = JSON.stringify(result.body);
    expect(raw).not.toContain('callback');
    expect(raw).not.toContain('should-not-leak');
    expect(raw).not.toContain('code_url');

    expect((await call('GET', '/api/admin/orders/o-nope', { cookie })).status).toBe(404);
  });
});

describe('退款登记', () => {
  it('finance 可登记全额退款：落库、写计费事件与审计，详情/筛选可见', async () => {
    const cookie = await login('finance@molan.app');
    const refund = await call<{
      ok: boolean;
      refundStatus: string;
      refundAmountCents: number;
      refundedAt: string;
      refundId: string | null;
    }>('POST', '/api/admin/orders/o-paid/refund', {
      cookie,
      body: { amountCents: 3900, reason: '用户申请退款', refundId: 'RF-001' },
    });

    expect(refund.status).toBe(200);
    expect(refund.body).toMatchObject({
      ok: true, refundStatus: 'refunded', refundAmountCents: 3900, refundId: 'RF-001',
    });
    expect(refund.body.refundedAt).toBeTruthy();

    const detail = await call<OrderDetail>('GET', '/api/admin/orders/o-paid', { cookie });
    expect(detail.body).toMatchObject({
      refundStatus: 'refunded',
      refundAmountCents: 3900,
      refundReason: '用户申请退款',
      refundId: 'RF-001',
    });
    expect(detail.body.events.map((event) => event.event)).toContain('refund.recorded');

    const filtered = await call<{ items: OrderItem[]; total: number }>(
      'GET', '/api/admin/orders?refundStatus=refunded', { cookie },
    );
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.items[0].id).toBe('o-paid');

    const audit = one<{ admin_email: string; reason: string; target_type: string; target_id: string }>(
      `SELECT admin_email, reason, target_type, target_id
       FROM admin_audit_logs WHERE action = 'order.refund.record'`,
    );
    expect(audit).toMatchObject({
      admin_email: 'finance@molan.app',
      reason: '用户申请退款',
      target_type: 'order',
      target_id: 'o-paid',
    });
    expect(one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM billing_events WHERE event = 'refund.recorded'",
    )?.n).toBe(1);
  });

  it('重复登记返回 409，不重复写事件与审计', async () => {
    const cookie = await login('finance@molan.app');
    const body = { amountCents: 3900, reason: '重复退款测试' };

    expect((await call('POST', '/api/admin/orders/o-paid/refund', { cookie, body })).status).toBe(200);
    const second = await call<{ error?: string }>('POST', '/api/admin/orders/o-paid/refund', { cookie, body });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('already_refunded');

    expect(one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM billing_events WHERE event = 'refund.recorded'",
    )?.n).toBe(1);
    expect(one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM admin_audit_logs WHERE action = 'order.refund.record'",
    )?.n).toBe(1);
  });

  it('金额超限 400、未支付订单 409、无 order:write 的角色 403、不存在 404', async () => {
    const finance = await login('finance@molan.app');

    const tooMuch = await call<{ error?: string }>('POST', '/api/admin/orders/o-paid/refund', {
      cookie: finance, body: { amountCents: 3901, reason: '金额超过实付' },
    });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error).toBe('amount_exceeds_order');

    const unpaid = await call<{ error?: string }>('POST', '/api/admin/orders/o-created/refund', {
      cookie: finance, body: { amountCents: 100, reason: '未支付也退' },
    });
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.error).toBe('not_refundable');

    const support = await login('support@molan.app');
    expect((await call('POST', '/api/admin/orders/o-paid/refund', {
      cookie: support, body: { amountCents: 100, reason: '客服尝试退款' },
    })).status).toBe(403);

    const ops = await login('ops@molan.app');
    expect((await call('POST', '/api/admin/orders/o-paid/refund', {
      cookie: ops, body: { amountCents: 100, reason: '运营尝试退款' },
    })).status).toBe(403);

    expect((await call('POST', '/api/admin/orders/o-nope/refund', {
      cookie: finance, body: { amountCents: 100, reason: '订单不存在' },
    })).status).toBe(404);
  });
});

describe('用户详情补充', () => {
  it('返回 planExpiresAt，便于客服回答"方案什么时候到期"', async () => {
    const cookie = await login('finance@molan.app');
    const result = await call<{ planExpiresAt: string | null; trialEndsAt: string | null }>(
      'GET', '/api/admin/users/u-alice', { cookie },
    );

    expect(result.status).toBe(200);
    expect(result.body.planExpiresAt).toBe('2027-01-01T00:00:00.000Z');
    expect(result.body.trialEndsAt).toBeNull();
  });
});