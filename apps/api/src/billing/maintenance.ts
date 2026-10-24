import { many, run } from '../db';
import { logger } from '../logger';
import { withMonitor } from '../observability';
import { expirePlans, expireUnpaidOrders, fulfillOrder, logBillingEvent, type OrderRow } from './fulfillment';
import { queryOrder, wechatConfigured } from './wechat';

/**
 * 支付运维定时任务：
 * 1. 关闭超时未支付订单（与微信 time_expire 保持一致）
 * 2. 主动查单补偿丢失的回调；查到 SUCCESS 就复用同一套幂等履约
 * 3. 付费方案到期降级（3 天宽限 → 试用）
 *
 * 全部通过 withMonitor 上报 Sentry Cron，未配置 DSN 时退化为 no-op。
 */

export const ORDER_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
export const PLAN_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** 只补偿最近 24 小时的订单；更早的交给月度对账人工处理 */
const RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 给微信回调留出 1 分钟，避免与正常回调竞争 */
const RECONCILE_MIN_AGE_MS = 60 * 1000;
const RECONCILE_BATCH = 50;

export interface ReconcileResult {
  checked: number;
  fulfilled: number;
  closed: number;
  mismatched: number;
  failed: number;
  skipped: boolean;
}

/** 关单状态：微信侧已关闭/撤销/支付失败，本地保持 created 没有意义 */
const CLOSED_TRADE_STATES = new Set(['CLOSED', 'REVOKED', 'PAYERROR']);

export async function reconcilePendingOrders(nowMs: number = Date.now()): Promise<ReconcileResult> {
  const result: ReconcileResult = { checked: 0, fulfilled: 0, closed: 0, mismatched: 0, failed: 0, skipped: false };
  if (!wechatConfigured()) {
    // 本地/未开通支付时没有可查的渠道单
    result.skipped = true;
    return result;
  }

  const from = new Date(nowMs - RECONCILE_WINDOW_MS).toISOString();
  const until = new Date(nowMs - RECONCILE_MIN_AGE_MS).toISOString();
  const orders = many<OrderRow>(
    "SELECT * FROM orders WHERE status = 'created' AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?",
    from, until, RECONCILE_BATCH,
  );

  for (const order of orders) {
    result.checked += 1;
    try {
      const remote = await queryOrder(order.out_trade_no);
      if (remote.trade_state === 'SUCCESS') {
        const total = Number(remote.amount?.total ?? 0);
        const fulfilled = fulfillOrder({
          orderId: order.id,
          transactionId: remote.transaction_id ?? `reconcile_${order.out_trade_no}`,
          amountCents: total,
          source: 'reconcile',
        });
        if (fulfilled.ok) {
          result.fulfilled += fulfilled.already ? 0 : 1;
        } else {
          result.mismatched += 1;
          logger.warn('billing_reconcile_mismatch', {
            orderId: order.id, reason: fulfilled.reason, expected: order.amount_cents, actual: total,
          });
        }
      } else if (CLOSED_TRADE_STATES.has(remote.trade_state)) {
        const changed = run(
          "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'created'",
          new Date(nowMs).toISOString(), order.id,
        );
        if (changed) {
          result.closed += 1;
          logBillingEvent(order.id, order.user_id, 'order_closed_by_reconcile', { tradeState: remote.trade_state });
        }
      }
    } catch (error) {
      result.failed += 1;
      // 上游报文可能含敏感信息，只记录状态码与订单号
      logger.warn('billing_reconcile_failed', {
        orderId: order.id, message: (error as Error).message.slice(0, 120),
      });
    }
  }

  return result;
}

async function orderSweep(): Promise<void> {
  const expired = expireUnpaidOrders();
  const reconciled = await reconcilePendingOrders();
  if (expired || reconciled.fulfilled || reconciled.closed || reconciled.mismatched || reconciled.failed) {
    logger.info('billing_order_sweep', {
      expired, checked: reconciled.checked, fulfilled: reconciled.fulfilled,
      closed: reconciled.closed, mismatched: reconciled.mismatched, failed: reconciled.failed,
    });
  }
}

function planSweep(): void {
  const downgraded = expirePlans();
  if (downgraded > 0) logger.info('plans_expired', { downgraded });
}

let started = false;

/** 进程内定时任务；与 HTTP 服务共享同一个 SQLite 连接，避免多写者。 */
export function startBillingMaintenance(): void {
  if (started) return;
  started = true;

  const runOrders = () => {
    void withMonitor('billing-orders', async () => {
      try {
        await orderSweep();
      } catch (error) {
        // 定时任务异常不能变成未处理的 Promise rejection
        logger.warn('billing_order_sweep_failed', { message: (error as Error).message.slice(0, 160) });
      }
    });
  };

  const runPlans = () => {
    void withMonitor('expire-plans', async () => {
      try {
        planSweep();
      } catch (error) {
        logger.warn('expire_plans_failed', { message: (error as Error).message.slice(0, 160) });
      }
    });
  };

  runOrders();
  runPlans();

  const orderTimer = setInterval(runOrders, ORDER_SWEEP_INTERVAL_MS);
  const planTimer = setInterval(runPlans, PLAN_SWEEP_INTERVAL_MS);
  orderTimer.unref();
  planTimer.unref();
}
