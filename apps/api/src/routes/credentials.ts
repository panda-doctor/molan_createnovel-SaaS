import { Router } from 'express';
import { z } from 'zod';
import { exec, logEvent, now, one } from '../db';
import { decryptSecret, encryptSecret } from '../crypto';
import { requireAuth } from '../auth';
import { rateLimit } from '../rate-limit';
import { logger } from '../logger';
import { config } from '../config';
import { asyncHandler } from '../http';

export const credentialsRouter = Router();
credentialsRouter.use(requireAuth);

const keySchema = z.object({
  key: z.string().min(20, 'Key 长度不正确').max(200).regex(/^sk-[A-Za-z0-9_-]+$/, 'Key 应以 sk- 开头'),
});

/** 保存（或轮换）用户自带的 DeepSeek Key。只回显后四位。 */
credentialsRouter.put('/', (req, res) => {
  const parsed = keySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_key', message: parsed.error.issues[0].message });
    return;
  }
  const plain = parsed.data.key.trim();
  const userId = req.user!.id;
  const cipher = encryptSecret(plain);
  const last4 = plain.slice(-4);
  const existing = one<{ user_id: string }>('SELECT user_id FROM api_keys WHERE user_id = ?', userId);
  if (existing) {
    exec("UPDATE api_keys SET cipher = ?, last4 = ?, status = 'active', updated_at = ? WHERE user_id = ?", cipher, last4, now(), userId);
  } else {
    exec('INSERT INTO api_keys (user_id, cipher, last4, status, updated_at) VALUES (?, ?, ?, ?, ?)', userId, cipher, last4, 'active', now());
  }
  logEvent(userId, 'api_key_saved', { last4 });
  logger.info('api_key_saved', { userId, last4 });
  res.json({ ok: true, keyMasked: `sk-••••••••${last4}` });
});

credentialsRouter.delete('/', (req, res) => {
  exec("UPDATE api_keys SET status = 'revoked', updated_at = ? WHERE user_id = ?", now(), req.user!.id);
  logEvent(req.user!.id, 'api_key_revoked');
  res.json({ ok: true });
});

/** 连通性测试：发一次 1 token 的最小请求，不落 llm_calls（避免污染用量）。 */
credentialsRouter.post('/test', rateLimit({ windowMs: 60_000, max: 6 }), asyncHandler(async (req, res) => {
  const row = one<{ cipher: string; status: string }>('SELECT cipher, status FROM api_keys WHERE user_id = ?', req.user!.id);
  if (!row || row.status !== 'active') {
    res.status(404).json({ error: 'no_key', message: '尚未绑定 API Key' });
    return;
  }
  let key: string;
  try {
    key = decryptSecret(row.cipher);
  } catch {
    res.status(500).json({ error: 'decrypt_failed', message: '密钥无法解密，请重新绑定' });
    return;
  }

  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    const response = await fetch(`${config.deepseekBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) {
      const body = await response.text();
      res.status(400).json({ error: 'upstream_error', message: `DeepSeek 返回 ${response.status}：${body.slice(0, 160)}` });
      return;
    }
    res.json({ ok: true, latencyMs: Date.now() - started });
  } catch (error) {
    res.status(400).json({ error: 'unreachable', message: `连接失败：${(error as Error).message.slice(0, 120)}` });
  }
}));
