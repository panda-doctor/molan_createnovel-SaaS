import { logger } from './logger';
import { processOutbox, type OutboxProcessResult } from './mail-outbox';
import { withMonitor } from './observability';

/**
 * 发件箱 worker：15 秒轮询一次，单进程（与 SQLite 单写约束一致）。
 * 定时器 unref，不阻塞进程退出；失败只记日志，业务请求不受影响。
 */

let timer: NodeJS.Timeout | null = null;

export function runMailWorkerOnce(): Promise<OutboxProcessResult> {
  return withMonitor('mail-worker', () => processOutbox());
}

export function startMailWorker(intervalMs: number = 15_000): void {
  if (timer) return;
  const tick = () => {
    void runMailWorkerOnce().catch((error) => {
      logger.warn('mail_worker_failed', { message: (error as Error).message.slice(0, 200) });
    });
  };
  tick();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}

export function stopMailWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
