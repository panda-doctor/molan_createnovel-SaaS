import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 支付链路集成测试：真实起 Express 实例 + 独立 SQLite 库，微信侧用 mock 模式。
 * 覆盖「金额不可篡改、回调幂等、超时关单、到期降级」四个最贵的失败场景。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-billing-test-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.PAYMENT_MOCK = '1';
process.env.MAIL_TRANSPORT = 'memory';

const { createApp } = await import('./app');
const { __resetRateLimit } = await import('./rate-limit');
const { exec, one } = await import('./db');
const { expirePlans, expireUnpaidOrders, fulfillOrder } = await import('./billing/fulfillment');

let server: Server;
let baseUrl = '';
let cookie = '';

interface CallResult {
  status: number;
  body: any;
}

async function call(path: string, init: RequestInit = {}): Promise<CallResult> {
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
  const body = type.includes('application/json') ? await response.json() : await response.text();
  return { status: response.status, body };
}

async function createOrder(plan: 'creator' | 'studio', months: number): Promise<any> {
  const { status, body } = await call('/billing/orders', {
    method: 'POST',
    body: JSON.stringify({ plan, months }),
  });
  expect(status).toBe(201);
  return body.order;
}

function userPlan(email: string) {
  return one<{ plan: string; plan_expires_at: string | null; trial_ends_at: string | null }>(
    'SELECT plan, plan_expires_at, trial_ends_at FROM users WHERE email = ?', email,
  );
}

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;

  const registered = await call('/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      email: 'billing@example.com',
      password: 'password123',
      name: '对账作者',
      phone: '13900001111',
    }),
  });
  expect(registered.status).toBe(201);
});

beforeEach(() => {
  __resetRateLimit();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录可能删不掉
  }
});

describe('订阅与支付', () => {
  it('未登录不能读取价目表或下单', async () => {
    const saved = cookie;
    cookie = '';
    expect((await call('/billing/plans')).status).toBe(401);
    expect((await call('/billing/orders', { method: 'POST', body: '{}' })).status).toBe(401);
    cookie = saved;
  });

  it('售卖权益文案与限额口径一致（防止「说的」与「做的」再次漂移）', async () => {
    const res = await call('/billing/plans');
    const byId: Record<string, { features: string[] }> = Object.fromEntries(
      res.body.plans.map((plan: { id: string; features: string[] }) => [plan.id, plan]),
    );

    // 数字必须与 apps/api/src/plans.ts 的 PLAN_LIMITS 一致（且由它派生）
    expect(byId.creator.features).toEqual(expect.arrayContaining([
      '最多 3 本书', '每本书每天 4 章', '每卷最多 18 章',
    ]));
    expect(byId.studio.features).toEqual(expect.arrayContaining([
      '最多 6 本书', '每本书每天 6 章', '每卷最多 30 章',
    ]));
    // 未实现的功能只能标为排期，不得作为既成事实售卖。
    // 2026-10-27：优先队列与批量导出已实现，文案改为陈述能力；若将来再承诺未实现的功能，
    // 必须带「（排期中）」字样。
    const studioFeatures = byId.studio.features.join('|');
    expect(studioFeatures).toContain('优先队列');
    expect(studioFeatures).toContain('批量导出');
    expect(studioFeatures).not.toContain('排期中');
    expect(studioFeatures).not.toContain('专属支持');
  });

  it('价目表来自服务端，忽略客户端传来的金额', async () => {
    const plans = await call('/billing/plans');
    expect(plans.status).toBe(200);
    expect(plans.body.plans).toHaveLength(2);
    expect(plans.body.mock).toBe(true);

    const order = await createOrder('creator', 1);
    expect(order.amountCents).toBe(3900);
    expect(order.months).toBe(1);
    expect(order.status).toBe('created');
    expect(order.codeUrl.startsWith('mock://')).toBe(true);

    // 客户端篡改金额不会影响服务端计价
    const tampered = await call('/billing/orders', {
      method: 'POST',
      body: JSON.stringify({ plan: 'studio', months: 3, amountCents: 1 }),
    });
    expect(tampered.status).toBe(201);
    expect(tampered.body.order.amountCents).toBe(53700);
  });

  it('非法方案或不支持的月数返回 400', async () => {
    const badPlan = await call('/billing/orders', {
      method: 'POST', body: JSON.stringify({ plan: 'enterprise', months: 1 }),
    });
    expect(badPlan.status).toBe(400);
    const badMonths = await call('/billing/orders', {
      method: 'POST', body: JSON.stringify({ plan: 'creator', months: 6 }),
    });
    expect(badMonths.status).toBe(400);
  });

  it('新下单会取消同一用户未支付旧单', async () => {
    const first = await createOrder('creator', 1);
    const second = await createOrder('creator', 3);
    const detail = await call(`/billing/orders/${first.id}`);
    expect(detail.body.status).toBe('cancelled');

    const payCancelled = await call(`/billing/orders/${first.id}/mock-pay`, { method: 'POST' });
    expect(payCancelled.status).toBe(409);
    expect(second.status).toBe('created');
  });

  it('重复支付回调只履约一次，到期时间不被重复顺延', async () => {
    const order = await createOrder('creator', 1);

    const first = await call(`/billing/orders/${order.id}/mock-pay`, { method: 'POST' });
    expect(first.status).toBe(200);
    expect(first.body.already).toBe(false);

    const afterFirst = userPlan('billing@example.com');
    expect(afterFirst?.plan).toBe('creator');
    expect(afterFirst?.plan_expires_at).toBeTruthy();

    for (let index = 0; index < 4; index += 1) {
      const again = await call(`/billing/orders/${order.id}/mock-pay`, { method: 'POST' });
      expect(again.status).toBe(200);
      expect(again.body.already).toBe(true);
    }
    expect(userPlan('billing@example.com')?.plan_expires_at).toBe(afterFirst?.plan_expires_at);
  });

  it('金额不一致则拒绝履约，订单保持待支付', async () => {
    // 先清空待支付订单，避免被新单取消
    const order = await createOrder('creator', 1);
    const result = fulfillOrder({
      orderId: order.id,
      transactionId: 'tampered_transaction',
      amountCents: order.amountCents - 1,
      source: 'notify',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('amount_mismatch');
    expect((await call(`/billing/orders/${order.id}`)).body.status).toBe('created');
  });

  it('超时未支付订单会被关闭，不能再履约', async () => {
    const order = await createOrder('creator', 1);
    exec('UPDATE orders SET expires_at = ? WHERE id = ?', '2020-01-01T00:00:00.000Z', order.id);

    expect(expireUnpaidOrders()).toBeGreaterThanOrEqual(1);
    expect((await call(`/billing/orders/${order.id}`)).body.status).toBe('expired');
    expect((await call(`/billing/orders/${order.id}/mock-pay`, { method: 'POST' })).status).toBe(409);
  });

  it('付费方案过期 3 天后降级为试用，并保留到期时间', async () => {
    const userId = one<{ id: string }>('SELECT id FROM users WHERE email = ?', 'billing@example.com')!.id;
    const expiredAt = new Date(Date.now() - 4 * 86_400_000).toISOString();
    exec("UPDATE users SET plan = 'studio', plan_expires_at = ? WHERE id = ?", expiredAt, userId);

    expect(expirePlans()).toBeGreaterThanOrEqual(1);
    const downgraded = userPlan('billing@example.com');
    expect(downgraded?.plan).toBe('trial');
    expect(new Date(downgraded!.trial_ends_at!).getTime()).toBe(
      new Date(expiredAt).getTime() + 3 * 86_400_000,
    );

    // 宽限期内不重复降级
    expect(expirePlans()).toBe(0);
  });
});
