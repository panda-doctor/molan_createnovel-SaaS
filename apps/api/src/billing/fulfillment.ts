import { exec, many, now, one, run, transaction } from '../db';
import { logger } from '../logger';
import { enqueueMail } from '../mail-outbox';
import { paymentReceiptMail } from '../mail-templates';
import { extendExpiry, planNameOf, type PaidPlan } from './plans';

/**
 * 履约：支付成功后升级方案并顺延到期时间。
 * 幂等靠状态机条件更新：只有 created 订单能变 paid，重复回调直接返回 already。
 */

export interface OrderRow {
  id: string;
  user_id: string;
  plan: PaidPlan;
  period_months: number;
  amount_cents: number;
  out_trade_no: string;
  transaction_id: string | null;
  status: string;
  code_url: string | null;
  paid_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export type FulfillResult =
  | { ok: true; already: boolean; planExpiresAt: string | null }
  | { ok: false; reason: 'not_found' | 'amount_mismatch' | 'cancelled' };

export function logBillingEvent(orderId: string | null, userId: string | null, event: string, payload: unknown = {}): void {
  try {
    exec(
      'INSERT INTO billing_events (id, order_id, user_id, event, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      `evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      orderId,
      userId,
      event,
      JSON.stringify(payload).slice(0, 2000),
      now(),
    );
  } catch (error) {
    logger.warn('billing_event_failed', { event, message: (error as Error).message.slice(0, 160) });
  }
}

function currentExpiry(userId: string): string | null {
  return one<{ plan_expires_at: string | null }>('SELECT plan_expires_at FROM users WHERE id = ?', userId)?.plan_expires_at ?? null;
}

export function fulfillOrder(input: {
  orderId: string;
  transactionId: string;
  amountCents: number;
  source: 'notify' | 'mock' | 'reconcile';
}): FulfillResult {
  const order = one<OrderRow>('SELECT * FROM orders WHERE id = ?', input.orderId);
  if (!order) return { ok: false, reason: 'not_found' };

  if (order.status === 'paid' || order.status === 'fulfilled') {
    return { ok: true, already: true, planExpiresAt: currentExpiry(order.user_id) };
  }
  if (order.status === 'cancelled' || order.status === 'expired') {
    return { ok: false, reason: 'cancelled' };
  }
  if (input.amountCents !== order.amount_cents) {
    logBillingEvent(order.id, order.user_id, 'amount_mismatch', {
      expected: order.amount_cents, actual: input.amountCents, transactionId: input.transactionId,
    });
    return { ok: false, reason: 'amount_mismatch' };
  }

  const fulfilled = transaction(() => {
    // 条件更新是幂等闸门：并发回调只有一个能拿到 changes=1
    const changed = run(
      "UPDATE orders SET status = 'paid', transaction_id = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status = 'created'",
      input.transactionId, now(), now(), order.id,
    );
    if (changed === 0) return null;

    const user = one<{ plan_expires_at: string | null; email: string }>(
      'SELECT plan_expires_at, email FROM users WHERE id = ?', order.user_id,
    );
    const expiresAt = extendExpiry(user?.plan_expires_at ?? null, order.period_months);
    exec(
      'UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?',
      order.plan, expiresAt, order.user_id,
    );
    exec("UPDATE orders SET status = 'fulfilled', updated_at = ? WHERE id = ?", now(), order.id);
    logBillingEvent(order.id, order.user_id, 'fulfilled', {
      source: input.source, plan: order.plan, months: order.period_months, amountCents: input.amountCents, expiresAt,
    });
    return { expiresAt, email: user?.email ?? null };
  });

  if (!fulfilled) {
    return { ok: true, already: true, planExpiresAt: currentExpiry(order.user_id) };
  }

  // 收据邮件失败不影响履约，留在 outbox 重试
  if (fulfilled.email) {
    const rendered = paymentReceiptMail({
      planName: planNameOf(order.plan),
      amountCents: order.amount_cents,
      months: order.period_months,
      orderId: order.out_trade_no,
      planExpiresAt: fulfilled.expiresAt.slice(0, 10),
    });
    enqueueMail({
      to: fulfilled.email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      kind: 'payment_receipt',
      dedupeKey: `payment_receipt:${order.id}`,
      userId: order.user_id,
    });
  }

  return { ok: true, already: false, planExpiresAt: fulfilled.expiresAt };
}

/** 超时未支付订单关闭；与微信侧 time_expire 保持一致。 */
export function expireUnpaidOrders(nowMs: number = Date.now()): number {
  return run(
    "UPDATE orders SET status = 'expired', updated_at = ? WHERE status = 'created' AND expires_at IS NOT NULL AND expires_at < ?",
    new Date(nowMs).toISOString(), new Date(nowMs).toISOString(),
  );
}

/**
 * 到期降级：付费方案过期后给 3 天宽限，之后降为试用并保留已写内容（只读 + 导出）。
 * 返回降级人数，供定时任务日志与告警。
 */
export function expirePlans(nowMs: number = Date.now()): number {
  const graceMs = 3 * 24 * 60 * 60 * 1000;
  const rows = many<{ id: string; plan: string; plan_expires_at: string }>(
    "SELECT id, plan, plan_expires_at FROM users WHERE plan IN ('creator','studio') AND plan_expires_at IS NOT NULL",
  );

  let downgraded = 0;
  for (const row of rows) {
    const expiry = new Date(row.plan_expires_at).getTime();
    if (!Number.isFinite(expiry) || expiry + graceMs > nowMs) continue;
    const trialEndsAt = new Date(expiry + graceMs).toISOString();
    exec("UPDATE users SET plan = 'trial', trial_ends_at = ? WHERE id = ?", trialEndsAt, row.id);
    logBillingEvent(null, row.id, 'plan_expired', { from: row.plan, planExpiresAt: row.plan_expires_at });
    downgraded += 1;
  }
  return downgraded;
}
