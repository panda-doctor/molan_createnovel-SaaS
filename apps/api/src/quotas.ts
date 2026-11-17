import { AI_LABEL_VERSION } from './ai-label';
import { exec, now, one, uid } from './db';
import { limitsFor, planOf } from './plans';

/**
 * 生成额度台账。
 * 入队时写 reserved 占额；任务成功置 done，失败置 failed 释放额度。
 * day 统一按东八区自然日切分（数据库仍存 UTC ISO 时间）。
 */
export function dayKey(date = new Date()): string {
  return new Date(date.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export interface QuotaState {
  limit: number | null;
  used: number;
  remaining: number | null;
}

export function generatedToday(userId: string, bookId: string, includeRegen = false): number {
  const kinds = includeRegen ? "kind IN ('new', 'regen')" : "kind = 'new'";
  const row = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM generation_logs
     WHERE user_id = ? AND book_id = ? AND day = ? AND ${kinds} AND status <> 'failed'`,
    userId, bookId, dayKey(),
  );
  return row?.n ?? 0;
}

/** 当日后台补额度之和；只影响 limit，不改变 PLAN_LIMITS 的基础口径。 */
export function grantedChapters(userId: string, bookId: string, day = dayKey()): number {
  const row = one<{ n: number | null }>(
    'SELECT SUM(chapters) AS n FROM quota_grants WHERE user_id = ? AND book_id = ? AND day = ?',
    userId, bookId, day,
  );
  return Number(row?.n ?? 0);
}

export function quotaFor(
  userId: string, bookId: string, plan: string | null | undefined, unlimited = false,
): QuotaState {
  // 内部账号：limit/remaining 为 null（不限），仍返回 used 供页面展示
  const base = unlimited ? null : limitsFor(plan).chaptersPerDay;
  // 试用版的 1 章/天覆盖“新章 + 重生成”；付费方案仍只把新章计入每日额度，
  // 重生成由 freeRegeneratePerChapter（null=不限）单独控制。
  const used = generatedToday(userId, bookId, planOf(plan) === 'trial');
  if (base == null) return { limit: null, used, remaining: null };
  const limit = base + grantedChapters(userId, bookId);
  return { limit, used, remaining: Math.max(0, limit - used) };
}

function insertLog(
  userId: string, bookId: string, chapterIndex: number | null,
  kind: 'new' | 'regen', jobId: string,
): void {
  exec(
    `INSERT INTO generation_logs (id, user_id, book_id, chapter_index, kind, day, job_id, status, ai_label_version, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
    uid(), userId, bookId, chapterIndex, kind, dayKey(), jobId, AI_LABEL_VERSION, now(),
  );
}

/** 章节落库后回填实际模型，导出标识与审计都以这里为准。 */
export function markChapterAi(jobId: string, chapterIndex: number, aiModel: string): void {
  exec(
    'UPDATE generation_logs SET ai_model = ?, ai_label_version = ? WHERE job_id = ? AND chapter_index = ?',
    aiModel, AI_LABEL_VERSION, jobId, chapterIndex,
  );
}

export function reserveNew(userId: string, bookId: string, chapterIndexes: number[], jobId: string): void {
  for (const chapterIndex of chapterIndexes) insertLog(userId, bookId, chapterIndex, 'new', jobId);
}

export function reserveRegen(userId: string, bookId: string, chapterIndex: number, jobId: string): void {
  insertLog(userId, bookId, chapterIndex, 'regen', jobId);
}

export function regenUsed(bookId: string, chapterIndex: number): number {
  const row = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM generation_logs
     WHERE book_id = ? AND chapter_index = ? AND kind = 'regen' AND status <> 'failed'`,
    bookId, chapterIndex,
  );
  return row?.n ?? 0;
}

/** 免费版：未导出 TXT 且该章重生成次数未用尽。 */
export function canFreeRegenerate(
  plan: string | null | undefined,
  exportedAt: string | null,
  bookId: string,
  chapterIndex: number,
  unlimited = false,
): boolean {
  if (unlimited) return true;
  const limit = limitsFor(plan).freeRegeneratePerChapter;
  if (limit == null) return true;
  if (exportedAt) return false;
  return regenUsed(bookId, chapterIndex) < limit;
}

/** 整卷任务结束后兜底：仍处于 reserved 的记录按任务结果收口。 */
export function markJobLogs(jobId: string, status: 'done' | 'failed'): void {
  exec("UPDATE generation_logs SET status = ? WHERE job_id = ? AND status = 'reserved'", status, jobId);
}

export function markChapterLog(jobId: string, chapterIndex: number, status: 'done' | 'failed'): void {
  exec(
    "UPDATE generation_logs SET status = ? WHERE job_id = ? AND chapter_index = ? AND status = 'reserved'",
    status, jobId, chapterIndex,
  );
}
