import { optimizeDatabase } from './db';
import { logger } from './logger';
import { withMonitor } from './observability';

/**
 * SQLite 日常维护：每天执行一次 PRAGMA optimize。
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
    });
  };

  timer = setInterval(tick, intervalMs);
  timer.unref();
}
