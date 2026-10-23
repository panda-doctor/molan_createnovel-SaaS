import { one } from './db';
import { decryptSecret } from './crypto';
import { logger } from './logger';

/**
 * 取用户绑定的 DeepSeek Key（解密后）。
 * 单独成文件是为了打破 generation ↔ memory 的循环依赖：
 * 摘要重算与章节生成都要读 Key，但二者不应互相 import。
 */
export function apiKeyFor(userId: string): string | undefined {
  const row = one<{ cipher: string; status: string }>('SELECT cipher, status FROM api_keys WHERE user_id = ?', userId);
  if (!row || row.status !== 'active') return undefined;
  try {
    return decryptSecret(row.cipher);
  } catch (error) {
    logger.error('api_key_decrypt_failed', { userId, message: (error as Error).message });
    return undefined;
  }
}
