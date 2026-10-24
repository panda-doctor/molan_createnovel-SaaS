import { createDecipheriv, createSign, createVerify, randomBytes } from 'node:crypto';
import { config } from '../config';

/**
 * 微信支付 API v3（Native 扫码）。
 * - 请求签名：RSA-SHA256 + 商户私钥
 * - 回调验签：平台公钥验证 Wechatpay-Signature
 * - 回调解密：AES-256-GCM + APIv3 密钥
 * 所有密钥只从环境变量读取，不落库、不打日志。
 */

const API_BASE = 'https://api.mch.weixin.qq.com';

export class WechatError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'WechatError';
    this.status = status;
  }
}

function pem(value: string): string {
  return value.includes('\\n') ? value.replace(/\\n/g, '\n') : value;
}

export function wechatConfigured(): boolean {
  return Boolean(
    config.wechatAppId
    && config.wechatMchId
    && config.wechatApiV3Key
    && config.wechatMchSerialNo
    && config.wechatMchPrivateKey
    && config.wechatPlatformPublicKey
    && config.wechatNotifyUrl,
  );
}

function authorization(method: string, urlPath: string, body: string): string {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(16).toString('hex');
  const message = `${method}\n${urlPath}\n${timestamp}\n${nonce}\n${body}\n`;
  const signature = createSign('RSA-SHA256')
    .update(message)
    .sign(pem(config.wechatMchPrivateKey), 'base64');
  return `WECHATPAY2-SHA256-RSA2048 mchid="${config.wechatMchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${config.wechatMchSerialNo}"`;
}

async function request<T>(method: 'GET' | 'POST', urlPath: string, payload?: unknown): Promise<T> {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${API_BASE}${urlPath}`, {
      method,
      headers: {
        Authorization: authorization(method, urlPath, body),
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'molan-api/0.1',
      },
      body: method === 'POST' ? body : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new WechatError(response.status, `微信支付 ${response.status}: ${text.slice(0, 200)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface NativeOrderInput {
  outTradeNo: string;
  description: string;
  amountCents: number;
  expiresAt: string;
}

export async function createNativeOrder(input: NativeOrderInput): Promise<{ codeUrl: string }> {
  const result = await request<{ code_url?: string }>('POST', '/v3/pay/transactions/native', {
    appid: config.wechatAppId,
    mchid: config.wechatMchId,
    description: input.description.slice(0, 120),
    out_trade_no: input.outTradeNo,
    time_expire: input.expiresAt,
    notify_url: config.wechatNotifyUrl,
    amount: { total: input.amountCents, currency: 'CNY' },
  });
  if (!result.code_url) throw new WechatError(502, '微信支付未返回二维码链接');
  return { codeUrl: result.code_url };
}

export interface WechatOrderQuery {
  trade_state: string;
  transaction_id?: string;
  amount?: { total?: number };
}

export function queryOrder(outTradeNo: string): Promise<WechatOrderQuery> {
  return request<WechatOrderQuery>(
    'GET',
    `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(config.wechatMchId)}`,
  );
}

/** 回调验签：时间戳容差 5 分钟，防重放。 */
export function verifyNotifySignature(input: {
  timestamp: string;
  nonce: string;
  signature: string;
  body: string;
  nowMs?: number;
}): boolean {
  const timestamp = Number(input.timestamp);
  if (!Number.isFinite(timestamp)) return false;
  const now = input.nowMs ?? Date.now();
  if (Math.abs(now - timestamp * 1000) > 5 * 60 * 1000) return false;

  const message = `${input.timestamp}\n${input.nonce}\n${input.body}\n`;
  try {
    return createVerify('RSA-SHA256')
      .update(message)
      .verify(pem(config.wechatPlatformPublicKey), input.signature, 'base64');
  } catch {
    return false;
  }
}

export interface NotifyResource {
  out_trade_no: string;
  transaction_id: string;
  trade_state: string;
  amount?: { total?: number };
}

export function decryptNotifyResource(resource: {
  ciphertext: string;
  nonce: string;
  associated_data?: string;
}): NotifyResource {
  const buffer = Buffer.from(resource.ciphertext, 'base64');
  const tag = buffer.subarray(buffer.length - 16);
  const data = buffer.subarray(0, buffer.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(config.wechatApiV3Key, 'utf8'), resource.nonce);
  decipher.setAuthTag(tag);
  if (resource.associated_data) decipher.setAAD(Buffer.from(resource.associated_data, 'utf8'));
  const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  return JSON.parse(plain) as NotifyResource;
}
