import { config } from './config';
import { many } from './db';
import { failJob } from './generation';
import { logger } from './logger';

/**
 * 运行超时看门狗（R2 的剩余部分）。
 *
 * 异常收口只能覆盖「抛出来的错误」；进程内的死锁、上游连接挂起、Promise 永不 settle
 * 都不会抛错，任务会永远停在 `running`：额度被占、SSE 没有终态、前端一直转圈。
 * 这里用「`updated_at` 超过阈值未刷新」作为卡死的判定信号，直接收口为 failed 并释放额度。
 *
 * 阈值必须大于单章最长可能耗时（LLM 5 分钟超时 × 重试/重写），默认 30 分钟。
 * 本模块只做扫描与收口，调度由 index.ts 的定时器负责。
 */

const DEFAULT_INTERVAL_MS = 60_000;

let timer: NodeJS.Timeout | null = null;

export interface StaleJobRow {
  id: string;
  type: string;
  chapter_index: number | null;
  updated_at: string;
}

/** 扫一轮并收口；返回被终止的任务 id，便于测试与观测。 */
export function sweepStaleRunningJobs(nowMs: number = Date.now()): string[] {
  const timeoutMs = config.jobRunningTimeoutMs;
  const cutoff = new Date(nowMs - timeoutMs).toISOString();
  const stale = many<StaleJobRow>(
    `SELECT id, type, chapter_index, updated_at FROM jobs
      WHERE status = 'running' AND updated_at < ?`,
    cutoff,
  );

  const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
  for (const job of stale) {
    const message = `任务运行超过 ${minutes} 分钟没有进度更新，已自动终止；可重新触发（已生成章节会自动跳过）`;
    // failJob：写失败明细 + 释放该任务所有 reserved 额度 + 状态收敛为 failed
    failJob(job.id, message, job.chapter_index, 'job_timeout');
    logger.warn('job_watchdog_timeout', {
      jobId: job.id,
      type: job.type,
      chapterIndex: job.chapter_index,
      updatedAt: job.updated_at,
      timeoutMs,
    });
  }
  return stale.map((job) => job.id);
}

/** 启动周期巡检（默认每分钟）；定时器 unref，不阻塞进程退出。 */
export function startJobWatchdog(intervalMs: number = DEFAULT_INTERVAL_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    try {
      sweepStaleRunningJobs();
    } catch (error) {
      // 看门狗自身失败不能拖垮 API：记日志，下一轮继续
      logger.error('job_watchdog_failed', { message: (error as Error).message.slice(0, 160) });
    }
  }, intervalMs);
  timer.unref();
}
