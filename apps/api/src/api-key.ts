import { one } from './db';
import { decryptSecret } from './crypto';
import { logger } from './logger';
import { llmProviderOrDefault, resolveLlmModel, type LlmProvider } from './llm-providers';

/**
 * 取用户绑定的 API Key（解密后）。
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

export interface LlmTarget {
  provider: LlmProvider;
  model: string;
}

/**
 * 解析用户选择的厂商/模型。没有绑定记录或厂商已下线时回退 DeepSeek；
 * 这样旧数据与配置被删的账号仍能运行，设置页会提示重新选择。
 */
export function llmTargetFor(userId: string): LlmTarget {
  const row = one<{ provider: string | null; model: string | null }>(
    'SELECT provider, model FROM api_keys WHERE user_id = ?', userId,
  );
  const provider = llmProviderOrDefault(row?.provider);
  return { provider, model: resolveLlmModel(provider, row?.model) };
}
