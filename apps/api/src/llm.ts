import { exec, now, uid } from './db';
import { logger } from './logger';
import { llmTargetFor } from './api-key';
import { chatCompletionsUrl } from './llm-providers';
import { costMicrosFor, estimateTokens } from './llm-pricing';

export interface LlmRequest {
  userId: string;
  apiKey?: string;
  /** 显式覆盖模型；不传时使用用户在设置页选择的厂商模型。 */
  model?: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
  jobId?: string;
  chapterIndex?: number;
  /** 未绑定 Key 时的演示输出生成器 */
  mock: () => string;
}

export interface LlmResponse {
  content: string;
  mock: boolean;
  latencyMs: number;
  /** 实际请求模型；mock 时为 mock */
  model: string;
  /** 实际厂商 id；mock 时为 mock */
  providerId: string;
  /** 本次调用消耗的 token（厂商 usage 或字符估算） */
  promptTokens: number;
  completionTokens: number;
  /** true = 厂商没返回 usage，按字符估算 */
  usageEstimated: boolean;
  /** 估算费用（微元）；未知模型为 null */
  costMicros: number | null;
}

interface SettledUsage {
  promptTokens: number;
  completionTokens: number;
  usageEstimated: boolean;
  costMicros: number | null;
}

/** 优先用厂商返回的 usage；缺失时按字符估算并标记 estimated，绝不伪装成精确值。 */
function settleUsage(
  providerId: string,
  model: string,
  promptChars: number,
  completionChars: number,
  usage?: { prompt_tokens?: number; completion_tokens?: number },
): SettledUsage {
  const precise = typeof usage?.prompt_tokens === 'number' && typeof usage?.completion_tokens === 'number';
  const promptTokens = precise ? Math.round(usage!.prompt_tokens!) : estimateTokens(promptChars);
  const completionTokens = precise ? Math.round(usage!.completion_tokens!) : estimateTokens(completionChars);
  const cost = costMicrosFor(providerId, model, promptTokens, completionTokens);
  return { promptTokens, completionTokens, usageEstimated: !precise, costMicros: cost.costMicros };
}

function record(args: {
  userId: string; jobId?: string; chapterIndex?: number; model: string; providerId: string;
  promptChars: number; completionChars: number; latencyMs: number; ok: boolean;
  promptTokens: number; completionTokens: number; usageEstimated: boolean; costMicros: number | null;
}): void {
  exec(
    `INSERT INTO llm_calls (id, user_id, job_id, chapter_index, model, provider, prompt_chars,
                            completion_chars, prompt_tokens, completion_tokens, cost_micros,
                            usage_estimated, latency_ms, ok, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), args.userId, args.jobId ?? null, args.chapterIndex ?? null, args.model, args.providerId,
    args.promptChars, args.completionChars, args.promptTokens, args.completionTokens, args.costMicros,
    args.usageEstimated ? 1 : 0, args.latencyMs, args.ok ? 1 : 0, now(),
  );
}

/**
 * 统一 LLM 入口：按用户 Key 调用、超时中断、指数退避、令牌台账。
 * 禁止在日志中输出 prompt 或 Key。
 */
export async function callLlm(req: LlmRequest): Promise<LlmResponse> {
  const target = llmTargetFor(req.userId);
  const model = req.model?.trim() || target.model;

  if (!req.apiKey) {
    const content = req.mock();
    const promptTokens = estimateTokens(req.prompt.length);
    const completionTokens = estimateTokens(content.length);
    record({
      userId: req.userId, jobId: req.jobId, chapterIndex: req.chapterIndex, model: 'mock',
      providerId: 'mock', promptChars: req.prompt.length, completionChars: content.length,
      promptTokens, completionTokens, usageEstimated: true,
      // 演示模式不产生费用：明确记 0，而不是让报表出现"未知费用"
      costMicros: 0, latencyMs: 0, ok: true,
    });
    return {
      content, mock: true, latencyMs: 0, model: 'mock', providerId: 'mock',
      promptTokens, completionTokens, usageEstimated: true, costMicros: 0,
    };
  }

  const started = Date.now();
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? 300_000);
    try {
      const response = await fetch(chatCompletionsUrl(target.provider), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${req.apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: req.prompt }],
          temperature: req.temperature ?? 0.7,
          max_tokens: req.maxTokens ?? 8192,
          stream: false,
          ...(req.json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`${target.provider.label} ${response.status}: ${body.slice(0, 200)}`);
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = payload.choices?.[0]?.message?.content?.trim() ?? '';
      if (!content) throw new Error('LLM 输出为空');

      const latencyMs = Date.now() - started;
      const settled = settleUsage(target.provider.id, model, req.prompt.length, content.length, payload.usage);
      record({
        userId: req.userId, jobId: req.jobId, chapterIndex: req.chapterIndex, model,
        providerId: target.provider.id, promptChars: req.prompt.length, completionChars: content.length,
        promptTokens: settled.promptTokens, completionTokens: settled.completionTokens,
        usageEstimated: settled.usageEstimated, costMicros: settled.costMicros, latencyMs, ok: true,
      });
      return {
        content, mock: false, latencyMs, model, providerId: target.provider.id,
        promptTokens: settled.promptTokens, completionTokens: settled.completionTokens,
        usageEstimated: settled.usageEstimated, costMicros: settled.costMicros,
      };
    } catch (error) {
      lastError = error as Error;
      logger.warn('llm_call_failed', { attempt, provider: target.provider.id, message: lastError.message.slice(0, 120) });
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }

  record({
    userId: req.userId, jobId: req.jobId, chapterIndex: req.chapterIndex, model,
    providerId: target.provider.id, promptChars: req.prompt.length, completionChars: 0,
    // 失败调用没有 completion，token 只能估算；费用记 null，不臆造扣费
    promptTokens: estimateTokens(req.prompt.length), completionTokens: 0,
    usageEstimated: true, costMicros: null, latencyMs: Date.now() - started, ok: false,
  });
  throw lastError ?? new Error('LLM 调用失败');
}

export type LlmFailureCode =
  | 'llm_auth'
  | 'llm_rate_limit'
  | 'llm_timeout'
  | 'llm_upstream'
  | 'llm_empty'
  | 'llm_unknown';

/** 把供应商错误归类成前端可操作的失败码，避免把整段上游报文直接展示给作者。 */
export function classifyLlmError(error: unknown): LlmFailureCode {
  const message = String((error as Error)?.message ?? error ?? '').toLowerCase();
  if (message.includes('401') || message.includes('403') || message.includes('unauthorized')) return 'llm_auth';
  if (message.includes('429') || message.includes('rate limit') || message.includes('quota')) return 'llm_rate_limit';
  if (message.includes('abort') || message.includes('timeout') || message.includes('timed out')) return 'llm_timeout';
  if (/\b5\d\d\b/.test(message)) return 'llm_upstream';
  if (message.includes('输出为空') || message.includes('empty')) return 'llm_empty';
  return 'llm_unknown';
}

/** 从模型输出中抽取 JSON 对象，容忍 markdown 代码块与前后解释。 */
export function extractJson<T>(raw: string): T | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
