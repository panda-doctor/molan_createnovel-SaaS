/**
 * 用量与成本聚合（P1-A）。
 *
 * 口径：
 *   - token / 费用都来自 `llm_calls`；历史行没有 token 字段，聚合时按 0 处理，
 *     接口额外返回 `legacyCalls` 让前端显示"暂无精确数据"，不伪造；
 *   - 费用单位是微元（1 元 = 1,000,000），由 `llm-pricing.ts` 在调用时估算；
 *   - 未知模型 `cost_micros` 为 NULL：只统计 token，不计入费用，单独计数 `unpricedCalls`。
 */
import { many, one } from './db';
import { PRICING_NOTE, PRICING_VERSION } from './llm-pricing';

export interface UsageRange {
  from: string;
  to: string;
}

export interface UsageTotals {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  estimatedCalls: number;
  unpricedCalls: number;
  /** 没有任何 token 数据的历史调用（多为改版前的记录） */
  legacyCalls: number;
}

export interface UsageByModel extends UsageTotals {
  provider: string | null;
  model: string;
}

export interface UsageByBook extends UsageTotals {
  bookId: string;
  title: string;
}

export interface UsageByChapter extends UsageTotals {
  chapterIndex: number | null;
}

export function parseUsageRange(from?: unknown, to?: unknown): UsageRange {
  const nowMs = Date.now();
  const parse = (value: unknown, fallbackMs: number): string => {
    const raw = typeof value === 'string' ? value.trim() : '';
    const time = raw ? Date.parse(raw) : Number.NaN;
    return new Date(Number.isFinite(time) ? time : fallbackMs).toISOString();
  };
  const fromIso = parse(from, nowMs - 30 * 86_400_000);
  const toIso = parse(to, nowMs);
  // 区间写反时自动纠正，不把空结果甩给前端
  return fromIso <= toIso ? { from: fromIso, to: toIso } : { from: toIso, to: fromIso };
}

/** alias 为空时用于无 JOIN 的查询；有 JOIN 时传 'c' 避免歧义。 */
function totalsColumns(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  return `
  COUNT(*) AS calls,
  COALESCE(SUM(${p}prompt_tokens), 0) AS prompt_tokens,
  COALESCE(SUM(${p}completion_tokens), 0) AS completion_tokens,
  COALESCE(SUM(${p}cost_micros), 0) AS cost_micros,
  COALESCE(SUM(CASE WHEN ${p}usage_estimated = 1 THEN 1 ELSE 0 END), 0) AS estimated_calls,
  COALESCE(SUM(CASE WHEN ${p}cost_micros IS NULL AND ${p}prompt_tokens IS NOT NULL AND ${p}model <> 'mock' THEN 1 ELSE 0 END), 0) AS unpriced_calls,
  COALESCE(SUM(CASE WHEN ${p}prompt_tokens IS NULL THEN 1 ELSE 0 END), 0) AS legacy_calls
`;
}

interface RawTotals {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_micros: number;
  estimated_calls: number;
  unpriced_calls: number;
  legacy_calls: number;
}

function toTotals(row: Partial<RawTotals> | undefined): UsageTotals {
  return {
    calls: row?.calls ?? 0,
    promptTokens: row?.prompt_tokens ?? 0,
    completionTokens: row?.completion_tokens ?? 0,
    costMicros: row?.cost_micros ?? 0,
    estimatedCalls: row?.estimated_calls ?? 0,
    unpricedCalls: row?.unpriced_calls ?? 0,
    legacyCalls: row?.legacy_calls ?? 0,
  };
}

export function usageTotals(userId: string, range: UsageRange): UsageTotals {
  const row = one<RawTotals>(
    `SELECT ${totalsColumns()} FROM llm_calls
      WHERE user_id = ? AND created_at >= ? AND created_at <= ?`,
    userId, range.from, range.to,
  );
  return toTotals(row);
}

export function usageByModel(userId: string, range: UsageRange): UsageByModel[] {
  const rows = many<RawTotals & { provider: string | null; model: string }>(
    `SELECT provider, model, ${totalsColumns()} FROM llm_calls
      WHERE user_id = ? AND created_at >= ? AND created_at <= ?
      GROUP BY provider, model
      ORDER BY cost_micros DESC, calls DESC`,
    userId, range.from, range.to,
  );
  return rows.map((row) => ({ provider: row.provider, model: row.model, ...toTotals(row) }));
}

/** 按书聚合：llm_calls 只有 job_id，需要经 jobs 关联到书；没有 job 的调用不归属任何书。 */
export function usageByBook(userId: string, range: UsageRange): UsageByBook[] {
  const rows = many<RawTotals & { book_id: string; title: string }>(
    `SELECT b.id AS book_id, b.title, ${totalsColumns('c')}
       FROM llm_calls c
       JOIN jobs j ON j.id = c.job_id
       JOIN books b ON b.id = j.book_id
      WHERE c.user_id = ? AND c.created_at >= ? AND c.created_at <= ? AND b.user_id = ?
      GROUP BY b.id, b.title
      ORDER BY cost_micros DESC, calls DESC`,
    userId, range.from, range.to, userId,
  );
  return rows.map((row) => ({ bookId: row.book_id, title: row.title, ...toTotals(row) }));
}

export interface BookUsage {
  bookId: string;
  from: string;
  to: string;
  totals: UsageTotals;
  byChapter: UsageByChapter[];
  byModel: UsageByModel[];
}

/** 单本书：按章 + 按模型；chapter_index 为 NULL 的是整卷/设定卡等非单章调用。 */
export function bookUsage(userId: string, bookId: string, range: UsageRange): BookUsage {
  const totalsRow = one<RawTotals>(
    `SELECT ${totalsColumns('c')}
       FROM llm_calls c
       JOIN jobs j ON j.id = c.job_id
       JOIN books b ON b.id = j.book_id
      WHERE c.user_id = ? AND b.id = ? AND b.user_id = ?
        AND c.created_at >= ? AND c.created_at <= ?`,
    userId, bookId, userId, range.from, range.to,
  );

  const chapterRows = many<RawTotals & { chapter_index: number | null }>(
    `SELECT c.chapter_index, ${totalsColumns('c')}
       FROM llm_calls c
       JOIN jobs j ON j.id = c.job_id
      WHERE c.user_id = ? AND j.book_id = ?
        AND c.created_at >= ? AND c.created_at <= ?
      GROUP BY c.chapter_index
      ORDER BY c.chapter_index ASC`,
    userId, bookId, range.from, range.to,
  );

  const modelRows = many<RawTotals & { provider: string | null; model: string }>(
    `SELECT c.provider, c.model, ${totalsColumns('c')}
       FROM llm_calls c
       JOIN jobs j ON j.id = c.job_id
      WHERE c.user_id = ? AND j.book_id = ?
        AND c.created_at >= ? AND c.created_at <= ?
      GROUP BY c.provider, c.model
      ORDER BY cost_micros DESC, calls DESC`,
    userId, bookId, range.from, range.to,
  );

  return {
    bookId,
    from: range.from,
    to: range.to,
    totals: toTotals(totalsRow),
    byChapter: chapterRows.map((row) => ({ chapterIndex: row.chapter_index, ...toTotals(row) })),
    byModel: modelRows.map((row) => ({ provider: row.provider, model: row.model, ...toTotals(row) })),
  };
}

export const USAGE_PRICING = { pricingVersion: PRICING_VERSION, note: PRICING_NOTE };
