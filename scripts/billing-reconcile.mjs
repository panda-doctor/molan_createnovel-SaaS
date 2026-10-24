/**
 * 支付对账（只读，不改库）：
 * 拉取最近 N 小时的本地订单，与微信支付侧逐笔比对，输出差异并以非零退出码告警。
 *
 * API 进程内的 billing/maintenance.ts 每 5 分钟会做一次主动查单补偿；
 * 本脚本用于值班巡检与月末核对，发现「本地 created、微信已支付」等不一致时立即暴露。
 *
 * 用法：
 *   node scripts/billing-reconcile.mjs                 # 最近 24 小时
 *   node scripts/billing-reconcile.mjs --hours 72
 *   node scripts/billing-reconcile.mjs --db .data/novel.db
 *
 * 环境变量：WECHAT_APP_ID / WECHAT_MCH_ID / WECHAT_API_V3_KEY /
 *          WECHAT_MCH_SERIAL_NO / WECHAT_MCH_PRIVATE_KEY
 * 未配置商户信息时跳过（退出码 0），只在输出里提示。
 */
import { DatabaseSync } from 'node:sqlite';
import { createSign, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);

function argValue(flag, fallback) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : fallback;
}

const dbPath = resolve(argValue('--db', process.env.DATABASE_PATH ?? '.data/novel.db'));
const hours = Number(argValue('--hours', '24'));
const mchId = process.env.WECHAT_MCH_ID ?? '';
const serialNo = process.env.WECHAT_MCH_SERIAL_NO ?? '';
const privateKey = (process.env.WECHAT_MCH_PRIVATE_KEY ?? '').replace(/\\n/g, '\n');

const API_BASE = 'https://api.mch.weixin.qq.com';

if (!Number.isFinite(hours) || hours <= 0) {
  console.error('--hours 必须是正数');
  process.exit(2);
}
if (!existsSync(dbPath)) {
  console.error(`库文件不存在：${dbPath}`);
  process.exit(2);
}
if (!mchId || !serialNo || !privateKey) {
  console.log('未配置微信商户信息（WECHAT_MCH_ID / WECHAT_MCH_SERIAL_NO / WECHAT_MCH_PRIVATE_KEY），本次跳过对账。');
  process.exit(0);
}

function authorization(method, urlPath, body) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(16).toString('hex');
  const message = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`;
  const signature = createSign('RSA-SHA256').update(message).sign(privateKey, 'base64');
  return `WECHATPAY2-SHA256-RSA2048 mchid="${mchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${serialNo}"`;
}

async function queryOrder(outTradeNo) {
  const urlPath = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(mchId)}`;
  const response = await fetch(`${API_BASE}${urlPath}`, {
    headers: {
      Authorization: authorization('GET', urlPath, ''),
      Accept: 'application/json',
      'User-Agent': 'molan-reconcile/0.1',
    },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`微信查单 ${response.status}: ${text.slice(0, 160)}`);
  return JSON.parse(text);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
const since = new Date(Date.now() - hours * 3600_000).toISOString();
const orders = db.prepare(
  `SELECT id, user_id, out_trade_no, amount_cents, status, paid_at, created_at
   FROM orders WHERE created_at >= ? ORDER BY created_at DESC`,
).all(since);
db.close();

console.log(`对账范围：${since} 之后 ${orders.length} 笔订单`);

const differences = [];
let checked = 0;
let failed = 0;

for (const order of orders) {
  checked += 1;
  try {
    const remote = await queryOrder(order.out_trade_no);
    const total = Number(remote.amount?.total ?? 0);
    if (remote.trade_state === 'SUCCESS') {
      if (order.status !== 'fulfilled') {
        differences.push({
          outTradeNo: order.out_trade_no, local: order.status, remote: 'SUCCESS',
          amount: total, reason: '微信已支付但本地未履约',
        });
      } else if (total !== order.amount_cents) {
        differences.push({
          outTradeNo: order.out_trade_no, local: order.status, remote: 'SUCCESS',
          amount: total, reason: `金额不一致：本地 ${order.amount_cents} 分`,
        });
      }
    } else if (['CLOSED', 'REVOKED', 'PAYERROR'].includes(remote.trade_state) && order.status === 'created') {
      differences.push({
        outTradeNo: order.out_trade_no, local: order.status, remote: remote.trade_state,
        amount: total, reason: '渠道已关单但本地仍为待支付',
      });
    }
  } catch (error) {
    failed += 1;
    console.error(`[ERROR] ${order.out_trade_no}: ${error.message.slice(0, 160)}`);
  }
}

for (const item of differences) {
  console.error(`[DIFF] ${item.outTradeNo} local=${item.local} remote=${item.remote} amount=${item.amount} ${item.reason}`);
}

console.log(`完成：检查 ${checked} 笔，差异 ${differences.length} 笔，查询失败 ${failed} 笔`);

if (differences.length > 0 || failed > 0) {
  const dsn = process.env.SENTRY_DSN;
  if (dsn) {
    try {
      const Sentry = await import('@sentry/node');
      Sentry.init({ dsn, environment: process.env.NODE_ENV ?? 'production', release: process.env.SENTRY_RELEASE ?? 'reconcile' });
      Sentry.captureMessage('billing_reconcile_diff', {
        level: 'error',
        tags: { job: 'billing-reconcile' },
        extra: { checked, differences: differences.length, failed, sample: differences.slice(0, 5) },
      });
      await Sentry.flush(3000);
    } catch (error) {
      console.error(`Sentry 上报失败：${error.message.slice(0, 120)}`);
    }
  }
  process.exit(1);
}

process.exit(0);
