import { createHash, randomBytes } from 'node:crypto';
import { now, uid } from './db';
import { store } from './data';

export type AuthTokenKind = 'verify_email' | 'reset_password';

/** 有效期：验证邮件 24 小时，重置密码 1 小时。 */
const TTL_MS: Record<AuthTokenKind, number> = {
  verify_email: 24 * 60 * 60 * 1000,
  reset_password: 60 * 60 * 1000,
};

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** 生成令牌并返回原文；数据库只落 sha256，原文只应出现在邮件链接里。 */
export async function issueAuthToken(userId: string, kind: AuthTokenKind): Promise<string> {
  const raw = randomBytes(32).toString('base64url');
  await store.exec(
    'INSERT INTO auth_tokens (id, user_id, kind, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    uid(), userId, kind, hashToken(raw), new Date(Date.now() + TTL_MS[kind]).toISOString(), now(),
  );
  return raw;
}

/**
 * 消费令牌：命中且未过期才返回 userId，并立即标记 used_at。
 * 一次性语义避免链接被转发后重复使用。
 */
export async function consumeAuthToken(raw: string, kind: AuthTokenKind): Promise<string | null> {
  if (!raw || raw.length < 20) return null;
  const row = await store.one<{ id: string; user_id: string; expires_at: string; used_at: string | null }>(
    'SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND kind = ?',
    hashToken(raw), kind,
  );
  if (!row || row.used_at || row.expires_at < now()) return null;
  await store.exec('UPDATE auth_tokens SET used_at = ? WHERE id = ?', now(), row.id);
  return row.user_id;
}

/** 使某类令牌全部失效（例如密码重置成功后，旧的重置链接立即作废）。 */
export async function invalidateAuthTokens(userId: string, kind: AuthTokenKind): Promise<void> {
  await store.exec(
    'UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL',
    now(), userId, kind,
  );
}
