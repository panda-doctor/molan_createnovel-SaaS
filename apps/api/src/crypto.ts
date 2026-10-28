import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { config, SESSION_TTL_MS } from './config';

/** 开发环境用 scrypt；生产应替换为 Argon2id（需要原生依赖，见 README 权衡说明）。 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const derived = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function masterKey(): Buffer {
  const raw = config.masterKey;
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  return createHash('sha256').update(raw).digest();
}

/** 信封加密：AES-256-GCM，返回 iv.tag.ciphertext 的 base64 串。 */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((part) => part.toString('base64')).join('.');
}

export function decryptSecret(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('密钥密文格式非法');
  const decipher = createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

export function maskKey(plain: string): string {
  return `sk-••••••••${plain.slice(-4)}`;
}

export interface SessionPayload {
  userId: string;
  exp: number;
  /** 会话作用域：用户端与管理员端互不通用。老 token 没有该字段，按 user 处理 */
  scope?: 'user' | 'admin';
  /** 会话纪元：与库里的 session_epoch 比对，用于登出/改密码后立即吊销（老 token 无此字段视为 0） */
  epoch?: number;
}

export function signSession(
  userId: string,
  options: { scope?: 'user' | 'admin'; ttlMs?: number; epoch?: number } = {},
): string {
  const payload: SessionPayload = {
    userId,
    exp: Date.now() + (options.ttlMs ?? SESSION_TTL_MS),
    scope: options.scope ?? 'user',
    epoch: options.epoch ?? 0,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySession(
  token: string | undefined,
  expectedScope: 'user' | 'admin' = 'user',
): SessionPayload | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
  if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.userId || payload.exp < Date.now()) return null;
    // 作用域必须匹配：用户 cookie 不能当管理员用，反之亦然
    if ((payload.scope ?? 'user') !== expectedScope) return null;
    return payload;
  } catch {
    return null;
  }
}
