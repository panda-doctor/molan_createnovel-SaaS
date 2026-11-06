/**
 * 后台订单：列表、详情与人工退款登记。
 *
 * 查询只给运营/客服/财务看订单与计费事件，不返回 `code_url`、支付证书或回调原文；
 * 退款只登记（后台不调用微信退款 API），实际退款仍在商户平台操作。
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { requireAdmin, requirePermission } from '../../admin/session';
import { exec, many, now, one, run, transaction, uid } from '../../db';

export const adminOrdersRouter = Router();

adminOrdersRouter.use(requireAdmin);

const ORDER_STATUSES = ['created', 'paid', 'fulfilled', 'cancelled', 'expired'] as const;
const REFUND_STATUSES = ['none', 'requested', 'refunded', 'failed'] as const;

const querySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  userId: z.string().trim().min(1).max(80).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  refundStatus: z.enum(REFUND_STATUSES).optional(),
  plan: z.string().trim().min(1).max(40).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(20),
});

const refundSchema = z.object({
  amountCents: z.coerce.number().int().positive('退款金额必须大于 0'),
  reason: z.string().trim().min(2, '退款理由至少 2 个字').max(200, '退款理由最多 200 个字'),
  refundId: z.string().trim().min(1).max(120).optional(),
}).strict('只接受 amountCents / reason / refundId 三个字段');

interface OrderRow {
  id: string;
  out_trade_no: string;
  user_id: string;
  user_name: string;
  user_email: string;
  plan: string;
  period_months: number;
  amount_cents: number;
  channel: string;
  status: string;
  refund_status: string;
  refund_amount_cents: number | null;
  refund_reason: string | null;
  refunded_at: string | null;
  refund_id: string | null;
  transaction_id: string | null;
  paid_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

interface BillingEventRow {
  id: string;
  event: string;
  created_at: string;
}

const ORDER_SELECT = `
  SELECT o.id, o.out_trade_no, o.user_id, u.name AS user_name, u.email AS user_email,
         o.plan, o.period_months, o.amount_cents, o.channel, o.status,
         o.refund_status, o.refund_amount_cents, o.refund_reason, o.refunded_at, o.refund_id,
         o.transaction_id, o.paid_at, o.expires_at, o.created_at, o.updated_at
  FROM orders o
  JOIN users u ON u.id = o.user_id
`;

function toOrderSummary(row: OrderRow) {
  return {
    id: row.id,
    outTradeNo: row.out_trade_no,
    userId: row.user_id,
    userName: row.user_name,
    userEmail: row.user_email,
    plan: row.plan,
    periodMonths: row.period_months,
    amountCents: row.amount_cents,
    channel: row.channel,
    status: row.status,
    refundStatus: row.refund_status,
    refundAmountCents: row.refund_amount_cents,
    refundReason: row.refund_reason,
    refundedAt: row.refunded_at,
    refundId: row.refund_id,
    transactionId: row.transaction_id,
    paidAt: row.paid_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 只取单值字符串参数：重复参数/空串忽略，交给 schema 用默认值。 */
function queryStrings(query: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

adminOrdersRouter.get('/', requirePermission('order:read'), (req, res) => {
  const parsed = querySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { q, userId, status, refundStatus, plan, from, to, page } = parsed.data;
  const pageSize = Math.min(parsed.data.pageSize, 100);

  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push('(o.out_trade_no LIKE ? OR o.transaction_id LIKE ? OR u.email LIKE ? OR u.name LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  if (userId) { where.push('o.user_id = ?'); params.push(userId); }
  if (status) { where.push('o.status = ?'); params.push(status); }
  if (refundStatus) { where.push('o.refund_status = ?'); params.push(refundStatus); }
  if (plan) { where.push('o.plan = ?'); params.push(plan); }
  if (from) { where.push('o.created_at >= ?'); params.push(from); }
  if (to) { where.push('o.created_at <= ?'); params.push(to); }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const total = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM orders o JOIN users u ON u.id = o.user_id ${whereSql}`,
    ...params,
  )?.n ?? 0;

  const rows = many<OrderRow>(
    `${ORDER_SELECT} ${whereSql}
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({
    items: rows.map(toOrderSummary),
    total,
    page,
    pageSize,
  });
});

adminOrdersRouter.get('/:id', requirePermission('order:read'), (req, res) => {
  const row = one<OrderRow>(`${ORDER_SELECT} WHERE o.id = ?`, req.params.id);
  if (!row) {
    res.status(404).json({ error: 'not_found', message: '订单不存在' });
    return;
  }

  // 事件只给名称与时间：payload 可能含回调原文/支付信息，不进入后台响应。
  const events = many<BillingEventRow>(
    'SELECT id, event, created_at FROM billing_events WHERE order_id = ? ORDER BY created_at ASC, id ASC',
    row.id,
  );

  res.json({
    ...toOrderSummary(row),
    events: events.map((event) => ({
      id: event.id,
      event: event.event,
      createdAt: event.created_at,
    })),
  });
});

/**
 * 人工退款登记：只记录后台处理结果，不调用微信退款 API。
 *
 * 条件更新 `refund_status='none' AND status IN ('paid','fulfilled')` 是并发闸门：
 * 重复提交/并发点击只有一个能成功，第二个返回 409；不重复写计费事件与审计。
 */
adminOrdersRouter.post('/:id/refund', requirePermission('order:write'), (req, res) => {
  const admin = req.admin!;
  const parsed = refundSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const order = one<OrderRow>(`${ORDER_SELECT} WHERE o.id = ?`, req.params.id);
  if (!order) {
    res.status(404).json({ error: 'not_found', message: '订单不存在' });
    return;
  }
  if (order.status !== 'paid' && order.status !== 'fulfilled') {
    res.status(409).json({ error: 'not_refundable', message: '只有已支付/已开通订单才能登记退款' });
    return;
  }
  if (order.refund_status !== 'none') {
    res.status(409).json({ error: 'already_refunded', message: '该订单已登记退款，不能重复提交' });
    return;
  }

  const { amountCents, reason, refundId } = parsed.data;
  if (amountCents > order.amount_cents) {
    res.status(400).json({ error: 'amount_exceeds_order', message: '退款金额不能超过订单实付金额' });
    return;
  }

  const refundedAt = now();
  const meta = clientMeta(req);
  const changed = transaction(() => {
    const updated = run(
      `UPDATE orders
          SET refund_status = 'refunded', refund_amount_cents = ?, refund_reason = ?,
              refunded_at = ?, refund_id = ?, updated_at = ?
        WHERE id = ? AND refund_status = 'none' AND status IN ('paid', 'fulfilled')`,
      amountCents, reason, refundedAt, refundId ?? null, refundedAt, order.id,
    );
    if (updated === 0) return false;

    exec(
      `INSERT INTO billing_events (id, order_id, user_id, event, payload, created_at)
       VALUES (?, ?, ?, 'refund.recorded', ?, ?)`,
      `refund_${uid()}`,
      order.id,
      order.user_id,
      JSON.stringify({ amountCents, refundId: refundId ?? null, source: 'admin' }).slice(0, 2000),
      refundedAt,
    );

    recordAudit({
      admin,
      action: 'order.refund.record',
      targetType: 'order',
      targetId: order.id,
      before: { status: order.status, refundStatus: order.refund_status },
      after: { refundStatus: 'refunded', refundAmountCents: amountCents, refundId: refundId ?? null },
      reason,
      ...meta,
    });
    return true;
  });

  if (!changed) {
    res.status(409).json({ error: 'already_refunded', message: '订单状态已变化，请刷新后重试' });
    return;
  }

  res.json({
    ok: true,
    id: order.id,
    refundStatus: 'refunded',
    refundAmountCents: amountCents,
    refundedAt,
    refundId: refundId ?? null,
  });
});