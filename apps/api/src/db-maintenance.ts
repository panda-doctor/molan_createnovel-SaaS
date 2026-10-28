import { optimizeDatabase } from './db';
import { logger } from './logger';
import { withMonitor } from './observability';
import { purgeExpired } from './retention';

/**
 * SQLite 日常维护（每天一次）：
 *   1. PRAGMA optimize —— 更新统计信息，避免查询计划退化；
 *   2. 按保留期清理日志类表 —— 否则 llm_calls / events / notifications / generation_logs 会无限增长。
 * Postgres 暂缓期间不引入额外组件，容量与延迟由 scripts/db-metrics.mjs 巡检。
 */

export const DB_MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;

let timer: NodeJS.Timeout | null = null;

export function startDbMaintenance(intervalMs: number = DB_MAINTENANCE_INTERVAL_MS): void {
  if (timer) return;

  const tick = () => {
    void withMonitor('db-optimize', async () => {
      try {
        optimizeDatabase();
        logger.info('db_optimized', {});
      } catch (error) {
        logger.warn('db_optimize_failed', { message: (error as Error).message.slice(0, 160) });
      }
      // 清理单独 try：优化失败不应连带跳过清理，反之亦然
      try {
        purgeExpired();
      } catch (error) {
        logger.warn('db_retention_failed', { message: (error as Error).message.slice(0, 160) });
      }
    });
  };

  timer = setInterval(tick, intervalMs);
  timer.unref();
}
