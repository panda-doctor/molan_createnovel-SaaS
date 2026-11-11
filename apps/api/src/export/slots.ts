/**
 * 导出并发闸门（R10）。
 *
 * DOCX 渲染是 CPU / 内存密集型：全局最多 2 个、单用户最多 1 个。
 * 单本导出与批量导出都必须经过这里——旧实现只在单本 DOCX 分支计数，
 * 批量接口完全绕过，可以同时起多个批量任务把内存打满。
 */
const MAX_ACTIVE = 2;

let active = 0;
const perUser = new Map<string, number>();

/** 申请一个导出槽；失败表示当前繁忙（调用方应返回 429）。 */
export function acquireExportSlot(userId: string): boolean {
  if (active >= MAX_ACTIVE) return false;
  if ((perUser.get(userId) ?? 0) >= 1) return false;
  active += 1;
  perUser.set(userId, (perUser.get(userId) ?? 0) + 1);
  return true;
}

/** 释放导出槽；必须在 finally 中调用，避免渲染抛错后永久占位。 */
export function releaseExportSlot(userId: string): void {
  active = Math.max(0, active - 1);
  const next = (perUser.get(userId) ?? 1) - 1;
  if (next <= 0) perUser.delete(userId);
  else perUser.set(userId, next);
}

/** 测试与巡检用：当前占用情况。 */
export function exportSlotSnapshot(): { active: number; users: number } {
  return { active, users: perUser.size };
}

/** 仅测试用：清空占用状态，避免用例之间互相污染。 */
export function __resetExportSlots(): void {
  active = 0;
  perUser.clear();
}
