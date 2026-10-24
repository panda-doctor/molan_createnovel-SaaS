import { config } from './config';
import { many, run } from './db';
import { logger } from './logger';
import { withMonitor } from './observability';

/**
 * 失败草稿治理：
 * 只清理「超过 24 小时 + 没有 canon + 没有排队/运行中的任务」的 planning 书。
 * 失败态由作者在新建页主动删除（立即释放方案额度），自动清理只兜底长期无人处理的草稿。
 */

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** 候选条件在查询与删除时使用同一口径，避免「查到之后又被重试」导致误删。 */
const STALE_DRAFT_WHERE = `
  status = 'planning'
  AND canon_json IS NULL
  AND created_at < ?
  AND NOT EXISTS (
    SELECT 1 FROM jobs
    WHERE jobs.book_id = books.id
      AND jobs.status IN ('queued', 'running')
  )
`;

export function staleDraftIds(nowMs: number = Date.now()): string[] {
  const cutoff = new Date(nowMs - DRAFT_TTL_MS).toISOString();
  return many<{ id: string }>(`SELECT id FROM books WHERE ${STALE_DRAFT_WHERE}`, cutoff).map((row) => row.id);
}

/**
 * 返回实际删除的数量。
 * dryRun=true 时只统计候选、不删除，用于上线首日观察量级。
 */
export function cleanupStaleDrafts(nowMs: number = Date.now(), dryRun: boolean = config.draftCleanupDryRun): number {
  const cutoff = new Date(nowMs - DRAFT_TTL_MS).toISOString();
  const candidates = many<{ id: string }>(`SELECT id FROM books WHERE ${STALE_DRAFT_WHERE}`, cutoff);
  if (dryRun) return 0;

  let deleted = 0;
  for (const candidate of candidates) {
    // 条件删除：候选生成后作者可能刚好重试，此时 NOT EXISTS 不成立就不会被删
    deleted += run(`DELETE FROM books WHERE id = ? AND ${STALE_DRAFT_WHERE}`, candidate.id, cutoff);
  }
  return deleted;
}

let timer: NodeJS.Timeout | null = null;

/** 启动时执行一次，之后每小时一次；定时器 unref 不阻塞进程退出。 */
export function startDraftCleanup(intervalMs: number = 60 * 60 * 1000): void {
  if (timer) return;

  const tick = () => {
    void withMonitor('draft-cleanup', () => {
      try {
        const candidates = staleDraftIds().length;
        const deleted = cleanupStaleDrafts();
        // 只记录数量，不记录书名或用户内容
        logger.info('draft_cleanup', { candidates, deleted, dryRun: config.draftCleanupDryRun });
      } catch (error) {
        logger.warn('draft_cleanup_failed', { message: (error as Error).message.slice(0, 200) });
      }
    });
  };

  tick();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}
