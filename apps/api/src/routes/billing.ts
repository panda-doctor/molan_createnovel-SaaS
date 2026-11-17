import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { exec, logEvent, many, now, one, uid } from '../db';
import { asyncHandler } from '../http';
import { requireAuth } from '../auth';
import { logger } from '../logger';
import { PAID_PLANS, planNameOf, quote } from '../billing/plans';
import { isUnlimited } from '../plans';
import {
  decryptNotifyResource, createNativeOrder, WechatError, wechatConfigured, verifyNotifySignature,
  type NotifyResource,
} from '../billing/wechat';
import { fulfillOrder, logBillingEvent, type OrderRow } from '../billing/fulfillment';

export const billingRouter = Router();

const ORDER_TTL_MS = 15 * 60 * 1000;

function shapeOrder(order: OrderRow) {
  return {
    id: order.id,
    plan: order.plan,
    planName: planNameOf(order.plan),
    months: order.period_months,
    amountCents: order.amount_cents,
    status: order.status,
    codeUrl: order.code_url,
    expiresAt: order.expires_at,
    paidAt: order.paid_at,
    createdAt: order.created_at,
  };
}

function newOutTradeNo(): string {
  return `ML${Date.now()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

/**
 * 微信回调：必须在 requireAuth 之前，微信不带会话。
 * 验签用原始 body，失败返回 401；重复回调由履约状态机保证只生效一次。
 */
billingRouter.post('/wechat/notify', asyncHandler(async (req, res) => {
  if (!wechatConfigured()) {
    res.status(503).json({ code: 'FAIL', message: '支付通道未配置' });
    return;
  }

  const rawBody = (req as unknown as { rawBody?: string }).rawBody;
  const timestamp = String(req.headers['wechatpay-timestamp'] ?? '');
  const nonce = String(req.headers['wechatpay-nonce'] ?? '');
  const signature = String(req.headers['wechatpay-signature'] ?? '');

  if (!rawBody || !timestamp || !nonce || !signature
    || !verifyNotifySignature({ timestamp, nonce, signature, body: rawBody })) {
    logger.warn('wechat_notify_bad_signature', { requestId: (res.locals.requestId as string) ?? '' });
    res.status(401).json({ code: 'FAIL', message: '签名验证失败' });
    return;
  }

  let payload: { event_type?: string; resource?: { ciphertext: string; nonce: string; associated_data?: string } };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    res.status(400).json({ code: 'FAIL', message: '报文格式错误' });
    return;
  }
  if (!payload.resource) {
    res.json({ code: 'SUCCESS', message: '成功' });
    return;
  }

  let resource: NotifyResource;
  try {
    resource = decryptNotifyResource(payload.resource);
  } catch (error) {
    // 密钥不匹配或密文被篡改：返回 400，让微信重试并留下可排查日志（不含密文）
    logger.warn('wechat_notify_decrypt_failed', {
      requestId: (res.locals.requestId as string) ?? '',
      message: (error as Error).message.slice(0, 120),
    });
    res.status(400).json({ code: 'FAIL', message: '报文解密失败' });
    return;
  }
  if (resource.trade_state !== 'SUCCESS') {
    logBillingEvent(null, null, 'notify_non_success', {
      outTradeNo: resource.out_trade_no, tradeState: resource.trade_state,
    });
    res.json({ code: 'SUCCESS', message: '成功' });
    return;
  }

  const order = one<OrderRow>('SELECT * FROM orders WHERE out_trade_no = ?', resource.out_trade_no);
  if (!order) {
    logBillingEvent(null, null, 'notify_order_missing', { outTradeNo: resource.out_trade_no });
    res.json({ code: 'SUCCESS', message: '成功' });
    return;
  }

  const result = fulfillOrder({
    orderId: order.id,
    transactionId: resource.transaction_id,
    amountCents: Number(resource.amount?.total ?? 0),
    source: 'notify',
  });

  if (!result.ok) {
    logBillingEvent(order.id, order.user_id, 'notify_fulfill_failed', { reason: result.reason });
    res.status(400).json({ code: 'FAIL', message: result.reason });
    return;
  }

  logEvent(order.user_id, 'payment_notify', { orderId: order.id, already: result.already });
  res.json({ code: 'SUCCESS', message: '成功' });
}));

billingRouter.use(requireAuth);

billingRouter.get('/plans', (req, res) => {
  const user = req.user!;
  res.json({
    plans: PAID_PLANS,
    currentPlan: user.plan,
    planExpiresAt: (one<{ plan_expires_at: string | null }>(
      'SELECT plan_expires_at FROM users WHERE id = ?', user.id,
    )?.plan_expires_at) ?? null,
    wechatConfigured: wechatConfigured(),
    mock: config.paymentMock,
  });
});

/** 下单：金额与方案由服务端价目表决定，前端只传方案与月数。 */
billingRouter.post('/orders', asyncHandler(async (req, res) => {
  // 内部无限制账号不参与售卖：避免误下单/误付款
  if (isUnlimited(req.user!)) {
    res.status(403).json({ error: 'unlimited_account', message: '内部账号无需购买方案' });
    return;
  }
  const parsed = z.object({
    plan: z.enum(['creator', 'studio']),
    months: z.union([z.literal(1), z.literal(3), z.literal(12)]),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '方案或购买时长不合法' });
    return;
  }

  const quoted = quote(parsed.data.plan, parsed.data.months);
  if (!quoted) {
    res.status(400).json({ error: 'invalid_plan', message: '价目表不存在该组合' });
    return;
  }
  if (!wechatConfigured() && !config.paymentMock) {
    res.status(503).json({
      error: 'billing_unavailable',
      message: '支付通道暂未开通，可联系管理员手动开通方案',
    });
    return;
  }

  const userId = req.user!.id;
  // 同一用户只保留一个待支付订单，避免二维码混乱
  exec("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE user_id = ? AND status = 'created'", now(), userId);

  const id = uid();
  const outTradeNo = newOutTradeNo();
  const expiresAt = new Date(Date.now() + ORDER_TTL_MS).toISOString();
  const description = `墨阑${quoted.plan.name}方案 ${quoted.period.months} 个月`;
  let codeUrl = `mock://pay/${id}`;

  if (!config.paymentMock) {
    try {
      const native = await createNativeOrder({
        outTradeNo,
        description,
        amountCents: quoted.period.amountCents,
        expiresAt,
      });
      codeUrl = native.codeUrl;
    } catch (error) {
      const message = error instanceof WechatError ? error.message : (error as Error).message;
      logger.error('wechat_order_failed', { userId, message: message.slice(0, 200) });
      res.status(502).json({ error: 'wechat_error', message: '微信下单失败，请稍后重试' });
      return;
    }
  }

  try {
    exec(
      `INSERT INTO orders (id, user_id, plan, period_months, amount_cents, channel, out_trade_no,
        status, code_url, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'wechat_native', ?, 'created', ?, ?, ?, ?)`,
      id, userId, quoted.plan.id, quoted.period.months, quoted.period.amountCents,
      outTradeNo, codeUrl, expiresAt, now(), now(),
    );
  } catch (error) {
    // 部分唯一索引兜底并发下单：同一用户已有待支付订单
    if (String((error as Error).message).toLowerCase().includes('unique')) {
      logger.warn('billing_order_conflict', { userId, outTradeNo });
      res.status(409).json({ error: 'order_in_progress', message: '已有待支付订单，请刷新后继续' });
      return;
    }
    throw error;
  }
  logBillingEvent(id, userId, 'order_created', {
    plan: quoted.plan.id, months: quoted.period.months, amountCents: quoted.period.amountCents,
  });

  const order = one<OrderRow>('SELECT * FROM orders WHERE id = ?', id);
  res.status(201).json({ order: shapeOrder(order!) });
}));

billingRouter.get('/orders', (req, res) => {
  const rows = many<OrderRow>(
    'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', req.user!.id,
  );
  res.json(rows.map(shapeOrder));
});

billingRouter.get('/orders/:id', (req, res) => {
  const order = one<OrderRow>('SELECT * FROM orders WHERE id = ? AND user_id = ?', req.params.id, req.user!.id);
  if (!order) {
    res.status(404).json({ error: 'not_found', message: '订单不存在' });
    return;
  }
  res.json(shapeOrder(order));
});

/** 仅本地/测试：模拟支付成功，用于走通履约与前端轮询。 */
billingRouter.post('/orders/:id/mock-pay', (req, res) => {
  if (!config.paymentMock) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const order = one<OrderRow>('SELECT * FROM orders WHERE id = ? AND user_id = ?', req.params.id, req.user!.id);
  if (!order) {
    res.status(404).json({ error: 'not_found', message: '订单不存在' });
    return;
  }
  const result = fulfillOrder({
    orderId: order.id,
    transactionId: `mock_${order.id}`,
    amountCents: order.amount_cents,
    source: 'mock',
  });
  if (!result.ok) {
    res.status(409).json({ error: result.reason, message: '订单状态不允许支付' });
    return;
  }
  res.json({ ok: true, already: result.already, planExpiresAt: result.planExpiresAt });
});
