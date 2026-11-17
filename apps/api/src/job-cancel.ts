/**
 * 任务取消注册表（P1 先提供信号，P3 补齐取消编排）。
 *
 * 单进程实现：与当前进程内队列一致；多实例部署时只能取消本实例持有的任务，
 * 真正的外置取消需要 BullMQ/Redis（见 docs/engineering-baseline.md §2）。
 */

const controllers = new Map<string, AbortController>();
const cancelled = new Set<string>();

/** 入队时注册；返回的 signal 会传给在飞 LLM 请求。 */
export function registerJob(jobId: string): AbortSignal {
  let controller = controllers.get(jobId);
  if (!controller) {
    controller = new AbortController();
    controllers.set(jobId, controller);
  }
  return controller.signal;
}

export function signalForJob(jobId: string | null | undefined): AbortSignal | undefined {
  if (!jobId) return undefined;
  return controllers.get(jobId)?.signal;
}

export function isCancelled(jobId: string | null | undefined): boolean {
  return Boolean(jobId && cancelled.has(jobId));
}

/** 标记取消并中断在飞请求；真正的状态收口由调用方负责。 */
export function markCancelled(jobId: string): void {
  cancelled.add(jobId);
  controllers.get(jobId)?.abort();
}

/** 任务结束（成功/失败/取消）后清理，避免 Map 随任务数无界增长。 */
export function clearJob(jobId: string): void {
  controllers.delete(jobId);
  cancelled.delete(jobId);
}
