/**
 * 进程内任务调度：全局并发上限 + 按方案优先 + 重启后可恢复。
 *
 * 为什么需要（改造前的三个真实问题）：
 *   1. **没有全局并发上限**：入队即 `setImmediate` 执行。工作室档 6 本书可以同时跑 6 个卷任务，
 *      共用同一把 DeepSeek Key，很容易撞上自己的限流（llm_rate_limit）。
 *   2. **工作室档承诺的「优先队列」没有承载**：所有用户的任务一视同仁。
 *   3. **重启即丢**：`recoverStaleJobs` 把 queued/running 一律判失败，用户得手动重触发。
 *
 * 现在：任务入队后由调度器按「方案优先级 → 入队顺序」派发，同时运行数不超过 MAX_CONCURRENT_JOBS；
 * 重启后由 generation.ts 从 `generation_logs` 的 reserved 记录重建剩余章节并续跑。
 *
 * 仍然是**单进程**实现：多实例部署前必须外置（见 docs/engineering-baseline.md §2）。
 */
import { config } from './config';
import { logger } from './logger';
import { clearJob, registerJob } from './job-cancel';

interface Entry {
  jobId: string;
  priority: number;
  seq: number;
  /** 同书任务串行：同一本书同一时刻最多一个 running 任务 */
  bookId?: string;
  run: () => Promise<void>;
}

const pending: Entry[] = [];
const running = new Map<string, Entry>();
const runningBooks = new Set<string>();
let seq = 0;

/** 方案优先级：工作室 > 创作者 > 试用。数值越大越先跑。 */
export function planRank(plan: string | null | undefined): number {
  if (plan === 'studio') return 2;
  if (plan === 'creator') return 1;
  return 0;
}

/** 当前并发上限（测试可通过 __setQueueConcurrency 覆盖） */
let concurrency = Math.min(8, Math.max(1, Number(config.maxConcurrentJobs) || 2));

export function setQueueConcurrency(value: number): void {
  concurrency = Math.min(8, Math.max(1, Math.trunc(value)));
  dispatch();
}

/**
 * 入队并按优先级派发。同一个 jobId 重复入队会被忽略（幂等），
 * 避免恢复流程与正常入队同时触发导致同一任务跑两遍。
 */
export function enqueueJob(
  jobId: string, priority: number, run: () => Promise<void>, bookId?: string,
): void {
  if (running.has(jobId) || pending.some((entry) => entry.jobId === jobId)) return;
  // 注册取消信号：在飞 LLM 请求会在取消时被中断
  registerJob(jobId);
  seq += 1;
  pending.push({ jobId, priority, seq, bookId, run });
  dispatch();
}

/** 取消排队中的任务；返回 true 表示已从队列移除（未开始执行）。 */
export function removePending(jobId: string): boolean {
  const index = pending.findIndex((entry) => entry.jobId === jobId);
  if (index === -1) return false;
  pending.splice(index, 1);
  return true;
}

function dispatch(): void {
  // 优先级降序；同优先级按入队顺序（seq）——保证不饿死先来的任务
  pending.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  while (running.size < concurrency) {
    // 跳过“同书已有 running 任务”的队首，让其他书继续并行。
    // 不直接 break：被该书阻塞的任务不应拖住后面其他书的队列。
    const index = pending.findIndex((entry) => !entry.bookId || !runningBooks.has(entry.bookId));
    if (index === -1) break;
    const [entry] = pending.splice(index, 1);
    if (entry.bookId) runningBooks.add(entry.bookId);
    running.set(entry.jobId, entry);
    void entry.run()
      .catch((error) => {
        // 任务自身的失败已在 runner 内落库（failJob）；这里只兜住未捕获异常，避免静默丢失
        logger.error('job_queue_runner_threw', {
          jobId: entry.jobId, message: (error as Error).message.slice(0, 200),
        });
      })
      .finally(() => {
        running.delete(entry.jobId);
        if (entry.bookId) runningBooks.delete(entry.bookId);
        clearJob(entry.jobId);
        dispatch();
      });
  }
}

export interface QueueSnapshot {
  concurrency: number;
  running: string[];
  pending: Array<{ jobId: string; priority: number }>;
}

export function queueSnapshot(): QueueSnapshot {
  return {
    concurrency,
    running: [...running.keys()],
    pending: pending.map((entry) => ({ jobId: entry.jobId, priority: entry.priority })),
  };
}

/** 仅测试使用：清空内存队列，避免用例之间互相影响。 */
export function __resetQueueForTests(): void {
  for (const entry of running.values()) clearJob(entry.jobId);
  for (const entry of pending) clearJob(entry.jobId);
  pending.length = 0;
  running.clear();
  runningBooks.clear();
  seq = 0;
  concurrency = Math.min(8, Math.max(1, Number(config.maxConcurrentJobs) || 2));
}