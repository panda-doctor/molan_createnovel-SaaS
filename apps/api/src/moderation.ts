import { createHash } from 'node:crypto';
import { config } from './config';
import { exec, now, uid } from './db';
import { logger } from './logger';
import { aliyunConfigured, aliyunModerationProvider } from './moderation/aliyun';
import { checkKeywords, keywordDecision, type KeywordHit } from './moderation/keywords';
import type {
  ModerationDecision, ModerationProvider, ModerationScene, ModerationVerdict,
} from './moderation/types';

export type { ModerationDecision, ModerationScene, ModerationVerdict } from './moderation/types';

/**
 * 内容审核入口：
 * - 高危内容阻断，低危内容标记 review（当前转人工/日志复核）；
 * - 外部审核超时或未配置时降级为关键词，绝不阻塞创作主流程；
 * - 只记录文本哈希与分类，不落原文与 prompt。
 */

export class ModerationBlockedError extends Error {
  readonly code = 'moderation_blocked';
  verdict: ModerationVerdict;

  constructor(verdict: ModerationVerdict) {
    const categories = verdict.categories.length ? verdict.categories.join('、') : '风险内容';
    super(`内容未通过审核（${categories}），请修改后重试`);
    this.name = 'ModerationBlockedError';
    this.verdict = verdict;
  }
}

export function isModerationBlocked(error: unknown): error is ModerationBlockedError {
  return error instanceof ModerationBlockedError;
}

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 32);
}

function severityOf(decision: ModerationDecision): number {
  return decision === 'block' ? 2 : decision === 'review' ? 1 : 0;
}

function worst(a: ModerationDecision, b: ModerationDecision): ModerationDecision {
  return severityOf(a) >= severityOf(b) ? a : b;
}

function keywordVerdict(hits: KeywordHit[], latencyMs: number, degraded: boolean): ModerationVerdict {
  return {
    decision: keywordDecision(hits),
    categories: [...new Set(hits.map((hit) => hit.category))],
    provider: 'keyword',
    latencyMs,
    degraded,
  };
}

function activeProvider(): ModerationProvider | null {
  if (config.moderationProvider === 'aliyun' && aliyunConfigured()) return aliyunModerationProvider;
  return null;
}

/** 审核状态供 /api/health 使用，不暴露凭据。 */
export function moderationStatus(): { provider: string; configured: boolean } {
  if (config.moderationProvider === 'off') return { provider: 'off', configured: true };
  if (config.moderationProvider === 'aliyun') {
    return { provider: 'aliyun', configured: aliyunConfigured() };
  }
  return { provider: 'keyword', configured: true };
}

function recordLog(input: {
  userId: string;
  scene: ModerationScene;
  verdict: ModerationVerdict;
  text: string;
  chapterId?: string;
  jobId?: string;
}): void {
  try {
    exec(
      `INSERT INTO moderation_logs
         (id, user_id, chapter_id, job_id, scene, provider, decision, categories, text_hash, latency_ms, degraded, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid(), input.userId, input.chapterId ?? null, input.jobId ?? null,
      input.scene, input.verdict.provider, input.verdict.decision,
      JSON.stringify(input.verdict.categories), hashText(input.text), input.verdict.latencyMs,
      input.verdict.degraded ? 1 : 0, now(),
    );
  } catch (error) {
    logger.warn('moderation_log_failed', { message: (error as Error).message.slice(0, 160) });
  }
}

export async function moderateText(input: {
  text: string;
  scene: ModerationScene;
  userId: string;
  chapterId?: string;
  jobId?: string;
}): Promise<ModerationVerdict> {
  const text = input.text.slice(0, 20_000);
  const started = Date.now();

  if (config.moderationProvider === 'off') {
    return { decision: 'pass', categories: [], provider: 'off', latencyMs: 0, degraded: false };
  }

  const hits = checkKeywords(text);
  const keyword = keywordVerdict(hits, Date.now() - started, false);
  // 关键词高危直接阻断，省掉一次外部调用
  if (keyword.decision === 'block') {
    recordLog({ userId: input.userId, scene: input.scene, verdict: keyword, text, chapterId: input.chapterId, jobId: input.jobId });
    return keyword;
  }

  const provider = activeProvider();
  if (!provider) {
    const verdict = { ...keyword, provider: 'keyword', degraded: config.moderationProvider !== 'keyword' };
    recordLog({ userId: input.userId, scene: input.scene, verdict, text, chapterId: input.chapterId, jobId: input.jobId });
    return verdict;
  }

  try {
    const remote = await provider.check({ text, scene: input.scene, userId: input.userId });
    const verdict: ModerationVerdict = {
      decision: worst(remote.decision, keyword.decision),
      categories: [...new Set([...remote.categories, ...keyword.categories])],
      provider: remote.provider,
      latencyMs: Date.now() - started,
      degraded: false,
    };
    recordLog({ userId: input.userId, scene: input.scene, verdict, text, chapterId: input.chapterId, jobId: input.jobId });
    return verdict;
  } catch (error) {
    // 外部审核不可用：关键词兜底 + 标记 degraded，任务继续
    logger.warn('moderation_degraded', {
      provider: provider.name,
      scene: input.scene,
      message: (error as Error).message.slice(0, 160),
    });
    const verdict: ModerationVerdict = {
      decision: keyword.decision,
      categories: [...new Set([...keyword.categories, 'moderation_degraded'])],
      provider: 'keyword',
      latencyMs: Date.now() - started,
      degraded: true,
    };
    recordLog({ userId: input.userId, scene: input.scene, verdict, text, chapterId: input.chapterId, jobId: input.jobId });
    return verdict;
  }
}

/** 阻断时抛错，调用方统一映射成 422 / 任务失败码 moderation_blocked。 */
export async function assertContentAllowed(input: {
  text: string;
  scene: ModerationScene;
  userId: string;
  chapterId?: string;
  jobId?: string;
}): Promise<ModerationVerdict> {
  const verdict = await moderateText(input);
  if (verdict.decision === 'block') throw new ModerationBlockedError(verdict);
  return verdict;
}
