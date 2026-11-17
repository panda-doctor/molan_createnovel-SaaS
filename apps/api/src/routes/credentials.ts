import { Router } from 'express';
import { z } from 'zod';
import { exec, logEvent, now, one } from '../db';
import { decryptSecret, encryptSecret } from '../crypto';
import { requireAuth } from '../auth';
import { rateLimit } from '../rate-limit';
import { logger } from '../logger';
import { asyncHandler } from '../http';
import { llmTargetFor } from '../api-key';
import { config } from '../config';
import {
  chatCompletionsUrl, findLlmProvider, llmProviderOrDefault, maskedKey, modelsUrl,
  publicLlmProviders, resolveLlmModel, shouldDisableThinking,
} from '../llm-providers';

export const credentialsRouter = Router();
credentialsRouter.use(requireAuth);

/** 只接受单个“非空白”Key；不再强制 sk- 前缀，兼容智谱等厂商。 */
const credentialSchema = z.object({
  key: z.string().trim().min(8, 'Key 长度不正确').max(300, 'Key 过长')
    .regex(/^\S+$/, 'Key 不能包含空白字符').optional(),
  provider: z.string().trim().min(1).max(40).optional(),
  model: z.string().trim().min(1, '模型不能为空').max(120, '模型名过长')
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, '模型名格式不正确').optional(),
}).strict('只接受 key / provider / model 三个字段');

const modelsSchema = z.object({
  key: z.string().trim().min(8, 'Key 长度不正确').max(300, 'Key 过长')
    .regex(/^\S+$/, 'Key 不能包含空白字符').optional(),
  provider: z.string().trim().min(1).max(40).optional(),
}).strict('只接受 key / provider 两个字段');

interface KeyRow {
  cipher: string;
  last4: string;
  provider: string | null;
  model: string | null;
  status: string;
}

credentialsRouter.get('/providers', (_req, res) => {
  res.json({ providers: publicLlmProviders() });
});

/** 用当前 Key（或临时传入的 Key）拉取厂商模型列表；临时 Key 不落库。 */
credentialsRouter.post('/models', rateLimit({ windowMs: 60_000, max: 6 }), asyncHandler(async (req, res) => {
  const parsed = modelsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const userId = req.user!.id;
  const row = one<KeyRow>(
    'SELECT cipher, last4, provider, model, status FROM api_keys WHERE user_id = ?', userId,
  );
  const provider = parsed.data.provider
    ? findLlmProvider(parsed.data.provider)
    : llmProviderOrDefault(row?.provider);
  if (!provider) {
    res.status(400).json({ error: 'unknown_provider', message: '未知的 API 厂商' });
    return;
  }

  let key = parsed.data.key?.trim();
  if (!key) {
    if (!row || row.status !== 'active') {
      res.status(400).json({ error: 'key_required', message: '请先填写该厂商的 API Key' });
      return;
    }
    if (row.provider && row.provider !== provider.id) {
      res.status(400).json({
        error: 'key_required_for_provider',
        message: '当前绑定的 Key 属于其他厂商，请重新填写',
      });
      return;
    }
    try {
      key = decryptSecret(row.cipher);
    } catch {
      res.status(500).json({ error: 'decrypt_failed', message: '密钥无法解密，请重新绑定' });
      return;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(modelsUrl(provider), {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      res.status(400).json({
        error: 'upstream_error',
        message: `${provider.label} 返回 ${response.status}：${body.slice(0, 160)}`,
      });
      return;
    }

    const payload = (await response.json()) as {
      data?: unknown;
      models?: unknown;
    };
    const source = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
    const ids = [...new Set(source
      .map((item) => (typeof item === 'string' ? item : (item as { id?: unknown })?.id))
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim()))].slice(0, 200);

    if (ids.length === 0) {
      res.status(400).json({ error: 'no_models', message: `${provider.label} 未返回可用模型` });
      return;
    }

    const savedModel = row?.provider === provider.id ? row.model : null;
    const preferred = [savedModel, provider.defaultModel, ...provider.suggestedModels]
      .find((candidate): candidate is string => Boolean(candidate && ids.includes(candidate)));
    const recommended = preferred ?? ids[0];

    logger.info('provider_models_fetched', { userId, provider: provider.id, count: ids.length });
    res.json({
      ok: true,
      provider: provider.id,
      providerLabel: provider.label,
      models: ids.map((id) => ({ id })),
      recommended,
    });
  } catch (error) {
    res.status(400).json({
      error: 'unreachable',
      message: `获取 ${provider.label} 模型失败：${(error as Error).message.slice(0, 120)}`,
    });
  } finally {
    clearTimeout(timer);
  }
}));

/** 保存/轮换 Key，或只更新厂商/模型（同厂商可不重填 Key）。 */
credentialsRouter.put('/', (req, res) => {
  const parsed = credentialSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_key', message: parsed.error.issues[0].message });
    return;
  }

  const userId = req.user!.id;
  const existing = one<KeyRow>(
    'SELECT cipher, last4, provider, model, status FROM api_keys WHERE user_id = ?', userId,
  );

  // provider 省略时：保留当前有效厂商；当前厂商已下线则回退默认。
  const requestedProvider = parsed.data.provider
    ?? (existing && findLlmProvider(existing.provider ?? '') ? existing.provider : undefined);
  const provider = requestedProvider ? findLlmProvider(requestedProvider) : llmProviderOrDefault(undefined);
  if (!provider) {
    res.status(400).json({ error: 'unknown_provider', message: '未知的 API 厂商' });
    return;
  }

  const sameProvider = existing?.provider === provider.id;
  const model = resolveLlmModel(provider, parsed.data.model ?? (sameProvider ? existing?.model : undefined));
  const plain = parsed.data.key?.trim();
  const keyRotated = Boolean(plain);

  if (!plain) {
    if (!existing || existing.status !== 'active') {
      res.status(400).json({ error: 'key_required', message: '请填写该厂商的 API Key' });
      return;
    }
    if (!sameProvider) {
      res.status(400).json({
        error: 'key_required_for_provider',
        message: '切换 API 厂商需要重新填写该厂商的 Key',
      });
      return;
    }
  }

  const cipher = plain ? encryptSecret(plain) : existing!.cipher;
  const last4 = plain ? plain.slice(-4) : existing!.last4;
  const updatedAt = now();

  if (existing) {
    exec(
      `UPDATE api_keys
          SET cipher = ?, last4 = ?, provider = ?, model = ?, status = 'active', updated_at = ?
        WHERE user_id = ?`,
      cipher, last4, provider.id, model, updatedAt, userId,
    );
  } else {
    exec(
      'INSERT INTO api_keys (user_id, cipher, last4, provider, model, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      userId, cipher, last4, provider.id, model, 'active', updatedAt,
    );
  }

  logEvent(userId, 'api_key_saved', { last4, provider: provider.id, model, keyRotated });
  logger.info('api_key_saved', { userId, provider: provider.id, model, keyRotated, last4 });
  res.json({
    ok: true,
    keyMasked: maskedKey(provider, last4),
    provider: provider.id,
    model,
    keyRotated,
  });
});

credentialsRouter.delete('/', (req, res) => {
  exec("UPDATE api_keys SET status = 'revoked', updated_at = ? WHERE user_id = ?", now(), req.user!.id);
  logEvent(req.user!.id, 'api_key_revoked');
  res.json({ ok: true });
});

/** 连通性测试：发一次 1 token 的最小请求，不落 llm_calls（避免污染用量）。 */
credentialsRouter.post('/test', rateLimit({ windowMs: 60_000, max: 6 }), asyncHandler(async (req, res) => {
  const row = one<KeyRow>(
    'SELECT cipher, last4, provider, model, status FROM api_keys WHERE user_id = ?', req.user!.id,
  );
  if (!row || row.status !== 'active') {
    res.status(404).json({ error: 'no_key', message: '尚未绑定 API Key' });
    return;
  }

  if (row.provider && !findLlmProvider(row.provider)) {
    res.status(400).json({ error: 'unknown_provider', message: '已绑定的 API 厂商不可用，请在设置页重新选择' });
    return;
  }
  const target = llmTargetFor(req.user!.id);
  let key: string;
  try {
    key = decryptSecret(row.cipher);
  } catch {
    res.status(500).json({ error: 'decrypt_failed', message: '密钥无法解密，请重新绑定' });
    return;
  }

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(chatCompletionsUrl(target.provider), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        ...(shouldDisableThinking(target.provider.id, target.model, config.llmThinking)
          ? { thinking: { type: 'disabled' } }
          : {}),
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      res.status(400).json({
        error: 'upstream_error',
        message: `${target.provider.label} 返回 ${response.status}：${body.slice(0, 160)}`,
      });
      return;
    }
    res.json({
      ok: true,
      latencyMs: Date.now() - started,
      provider: target.provider.id,
      providerLabel: target.provider.label,
      model: target.model,
    });
  } catch (error) {
    res.status(400).json({ error: 'unreachable', message: `连接失败：${(error as Error).message.slice(0, 120)}` });
  } finally {
    clearTimeout(timer);
  }
}));