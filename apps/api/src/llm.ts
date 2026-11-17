import { config } from './config';
import { exec, now, uid } from './db';
import { logger } from './logger';
import { llmTargetFor } from './api-key';
import { chatCompletionsUrl, shouldDisableThinking, supportsThinkingToggle, type LlmProvider } from './llm-providers';
import { costMicrosFor, estimateTokens } from './llm-pricing';
import { LLM_BUDGETS, LLM_BUDGET_ESCALATION } from './llm-budgets';
import { isCancelled, signalForJob } from './job-cancel';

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

export type LlmErrorCode =
  | 'llm_auth'
  | 'llm_rate_limit'
  | 'llm_timeout'
  | 'llm_upstream'
  | 'llm_empty'
  | 'llm_budget'
  | 'llm_truncated'
  | 'llm_blocked'
  | 'llm_cancelled'
  | 'llm_unknown';

/** 保留旧名字，canon.ts 等处以 LlmFailureCode 引用。 */
export type LlmFailureCode = LlmErrorCode;

/**
 * 语义化错误：调用方按 code 决定重试/提示，
 * 不再靠正则解析 "LLM 输出为空" 这类文案。
 */
export class LlmCallError extends Error {
  code: LlmErrorCode;
  status?: number;
  finishReason?: string | null;

  constructor(
    code: LlmErrorCode,
    message: string,
    options: { status?: number; finishReason?: string | null } = {},
  ) {
    super(message);
    this.name = 'LlmCallError';
    this.code = code;
    this.status = options.status;
    this.finishReason = options.finishReason ?? null;
  }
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
  /** 厂商返回的结束原因；缺失时 null */
  finishReason: string | null;
  /** 实际请求次数（含预算升级重试） */
  attempts: number;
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
  finishReason?: string | null; errorCode?: string | null; attempts: number; reasoningChars?: number;
}): void {
  exec(
    `INSERT INTO llm_calls (id, user_id, job_id, chapter_index, model, provider, prompt_chars,
                            completion_chars, prompt_tokens, completion_tokens, cost_micros,
                            usage_estimated, finish_reason, error_code, attempts, reasoning_chars,
                            latency_ms, ok, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), args.userId, args.jobId ?? null, args.chapterIndex ?? null, args.model, args.providerId,
    args.promptChars, args.completionChars, args.promptTokens, args.completionTokens, args.costMicros,
    args.usageEstimated ? 1 : 0, args.finishReason ?? null, args.errorCode ?? null,
    args.attempts, args.reasoningChars ?? 0, args.latencyMs, args.ok ? 1 : 0, now(),
  );
}

function httpError(status: number, body: string, providerLabel: string): LlmCallError {
  const message = `${providerLabel} ${status}: ${body.slice(0, 200)}`;
  const code: LlmErrorCode = status === 401 || status === 403
    ? 'llm_auth'
    : status === 429
      ? 'llm_rate_limit'
      : status >= 500
        ? 'llm_upstream'
        : 'llm_upstream';
  return new LlmCallError(code, message, { status });
}

function cancelledError(): LlmCallError {
  return new LlmCallError('llm_cancelled', '任务已取消');
}

function normalizeFailure(
  raw: unknown,
  ctx: { externalAborted: boolean; timedOut: boolean; timeoutMs: number },
): LlmCallError {
  if (raw instanceof LlmCallError) {
    if (ctx.externalAborted) return cancelledError();
    return raw;
  }
  if (ctx.externalAborted) return cancelledError();
  if (ctx.timedOut) {
    return new LlmCallError('llm_timeout', `LLM 调用超时（${Math.round(ctx.timeoutMs / 1000)} 秒）`);
  }
  return new LlmCallError('llm_upstream', String((raw as Error)?.message ?? raw ?? 'LLM 调用失败').slice(0, 300));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 统一 LLM 入口：按用户 Key 调用、超时/取消中断、按错误语义重试、令牌台账。
 *
 * 重试策略（P1）：
 *   - 401/403、内容拦截、取消：不重试（重试也不会变好）
 *   - finish_reason=length（空或截断）：预算放大 1.5 倍再试一次；到上限就失败
 *   - 空输出（stop）：原样再试一次
 *   - 429/5xx/超时/网络：最多 3 次，指数退避
 *
 * 禁止在日志中输出 prompt 或 Key。
 */
export async function callLlm(req: LlmRequest): Promise<LlmResponse> {
  const target = llmTargetFor(req.userId);
  const model = req.model?.trim() || target.model;
  const provider: LlmProvider = target.provider;
  // 厂商上限与全局上限夹取；预算只影响请求，不影响台账成本口径
  const cap = Math.max(256, Math.min(provider.maxOutputTokens, config.llmMaxOutputTokens));
  const baseBudget = Math.max(256, Math.min(req.maxTokens ?? LLM_BUDGETS.chapter, cap));
  const timeoutMs = req.timeoutMs ?? 300_000;
  // DeepSeek Flash / V4 Pro 默认思考且 effort=high；写作/JSON 任务关闭思考，
  // 否则思维链会和正文抢 max_tokens，出现“思考 1.8 万字符、正文为空”。
  let thinkingDisabled = shouldDisableThinking(provider.id, model, config.llmThinking);
  let thinkingFallbackTried = false;

  if (isCancelled(req.jobId)) throw cancelledError();

  if (!req.apiKey) {
    const content = req.mock();
    const promptTokens = estimateTokens(req.prompt.length);
    const completionTokens = estimateTokens(content.length);
    record({
      userId: req.userId, jobId: req.jobId, chapterIndex: req.chapterIndex, model: 'mock',
      providerId: 'mock', promptChars: req.prompt.length, completionChars: content.length,
      promptTokens, completionTokens, usageEstimated: true,
      // 演示模式不产生费用：明确记 0，而不是让报表出现"未知费用"
      costMicros: 0, latencyMs: 0, ok: true, attempts: 1,
    });
    return {
      content, mock: true, latencyMs: 0, model: 'mock', providerId: 'mock',
      promptTokens, completionTokens, usageEstimated: true, costMicros: 0,
      finishReason: null, attempts: 1,
    };
  }

  const started = Date.now();
  let budget = baseBudget;
  let attempts = 0;
  let escalated = false;
  let fallbackTried = false;
  let emptyRetried = false;
  let lastError: LlmCallError | null = null;
  let lastFinishReason: string | null = null;
  let lastReasoningChars = 0;

  while (attempts < 3) {
    attempts += 1;
    const external = signalForJob(req.jobId);
    if (isCancelled(req.jobId) || external?.aborted) {
      lastError = cancelledError();
      break;
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    external?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(chatCompletionsUrl(provider), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${req.apiKey}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: req.prompt }],
          temperature: req.temperature ?? 0.7,
          max_tokens: budget,
          stream: false,
          ...(req.json ? { response_format: { type: 'json_object' } } : {}),
          ...(thinkingDisabled ? { thinking: { type: 'disabled' } } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        throw httpError(response.status, body, provider.label);
      }

      const payload = (await response.json()) as {
        choices?: Array<{
          message?: { content?: string; reasoning_content?: string; reasoning?: string };
          finish_reason?: string | null;
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = payload.choices?.[0];
      const content = choice?.message?.content?.trim() ?? '';
      const reasoning = String(choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '');
      const finishReason = choice?.finish_reason ?? null;
      lastFinishReason = finishReason;
      lastReasoningChars = reasoning.length;

      if (isCancelled(req.jobId) || external?.aborted) throw cancelledError();
      if (finishReason === 'content_filter') {
        throw new LlmCallError('llm_blocked', '内容被模型安全策略拦截', { finishReason });
      }
      if (finishReason === 'length' && !content) {
        const thinkingLabel = supportsThinkingToggle(provider.id, model)
          ? (thinkingDisabled ? '思考模式已关闭' : '思考模式开启')
          : '该模型无思考开关';
        throw new LlmCallError(
          'llm_budget',
          `模型输出预算耗尽（model=${model}，max_tokens=${budget}，${thinkingLabel}，思考内容 ${reasoning.length} 字符）`,
          { finishReason },
        );
      }
      if (finishReason === 'length') {
        throw new LlmCallError(
          'llm_truncated',
          `模型输出被截断（max_tokens=${budget}），已生成 ${content.length} 字符`,
          { finishReason },
        );
      }
      if (!content) {
        throw new LlmCallError('llm_empty', 'LLM 输出为空', { finishReason });
      }

      const latencyMs = Date.now() - started;
      const settled = settleUsage(provider.id, model, req.prompt.length, content.length, payload.usage);
      record({
        userId: req.userId, jobId: req.jobId, chapterIndex: req.chapterIndex, model,
        providerId: provider.id, promptChars: req.prompt.length, completionChars: content.length,
        promptTokens: settled.promptTokens, completionTokens: settled.completionTokens,
        usageEstimated: settled.usageEstimated, costMicros: settled.costMicros,
        latencyMs, ok: true, finishReason, attempts, reasoningChars: reasoning.length,
      });
      return {
        content, mock: false, latencyMs, model, providerId: provider.id,
        promptTokens: settled.promptTokens, completionTokens: settled.completionTokens,
        usageEstimated: settled.usageEstimated, costMicros: settled.costMicros,
        finishReason, attempts,
      };
    } catch (raw) {
      const externalAborted = Boolean(external?.aborted);
      const timedOut = controller.signal.aborted && !externalAborted;
      const error = normalizeFailure(raw, { externalAborted, timedOut, timeoutMs });
      lastError = error;
      lastFinishReason = error.finishReason ?? lastFinishReason;

      const nextBudget = Math.min(cap, Math.ceil(budget * LLM_BUDGET_ESCALATION));
      let retry = false;
      if (thinkingDisabled && !thinkingFallbackTried && error.status === 400
        && /thinking|unknown field|unsupported/i.test(error.message)) {
        // 代理/旧网关不认识 thinking 参数：去掉参数原样再试一次，避免把兼容性问题当模型故障
        thinkingDisabled = false;
        thinkingFallbackTried = true;
        retry = true;
      } else if (error.code === 'llm_budget' || error.code === 'llm_truncated') {
        // 预算不够：放大一次；已经到上限就立刻失败，别用同样的预算重跑
        if (!escalated && nextBudget > budget) {
          budget = nextBudget;
          escalated = true;
          retry = true;
        }
      } else if (error.code === 'llm_empty') {
        if (!emptyRetried) {
          emptyRetried = true;
          retry = true;
        }
      } else if (error.code === 'llm_auth' || error.code === 'llm_blocked' || error.code === 'llm_cancelled') {
        retry = false;
      } else if (error.status === 400 && escalated && !fallbackTried) {
        // 部分厂商不支持更大的 max_tokens：回落原预算再试一次
        budget = baseBudget;
        fallbackTried = true;
        retry = true;
      } else {
        retry = attempts < 3;
      }

      logger.warn('llm_call_failed', {
        attempt: attempts,
        provider: provider.id,
        code: error.code,
        status: error.status,
        finishReason: lastFinishReason,
        maxTokens: budget,
        thinkingDisabled,
        message: error.message.slice(0, 160),
      });

      if (!retry) break;
      // 预算/空输出/参数回落重试立即执行；网络类错误保留退避
      const transient = error.code !== 'llm_budget'
        && error.code !== 'llm_truncated'
        && error.code !== 'llm_empty'
        && error.status !== 400;
      if (transient) await sleep(3000 * attempts);
    } finally {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    }
  }

  const failure = lastError ?? new LlmCallError('llm_upstream', 'LLM 调用失败');
  record({
    userId: req.userId, jobId: req.jobId, chapterIndex: req.chapterIndex, model,
    providerId: provider.id, promptChars: req.prompt.length, completionChars: 0,
    // 失败调用没有 completion，token 只能估算；费用记 null，不臆造扣费
    promptTokens: estimateTokens(req.prompt.length), completionTokens: 0,
    usageEstimated: true, costMicros: null, latencyMs: Date.now() - started, ok: false,
    finishReason: lastFinishReason, errorCode: failure.code, attempts, reasoningChars: lastReasoningChars,
  });
  throw failure;
}

/** 把供应商错误归类成前端可操作的失败码；新代码优先读语义化 code。 */
export function classifyLlmError(error: unknown): LlmFailureCode {
  if (error instanceof LlmCallError) return error.code;
  const message = String((error as Error)?.message ?? error ?? '').toLowerCase();
  if (message.includes('401') || message.includes('403') || message.includes('unauthorized')) return 'llm_auth';
  if (message.includes('429') || message.includes('rate limit') || message.includes('quota')) return 'llm_rate_limit';
  if (message.includes('abort') || message.includes('timeout') || message.includes('timed out')) return 'llm_timeout';
  if (/\b5\d\d\b/.test(message)) return 'llm_upstream';
  if (message.includes('输出为空') || message.includes('empty')) return 'llm_empty';
  if (message.includes('截断') || message.includes('length')) return 'llm_truncated';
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
