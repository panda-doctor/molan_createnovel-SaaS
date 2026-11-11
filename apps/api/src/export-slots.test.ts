import { beforeEach, describe, expect, it } from 'vitest';
import { __resetExportSlots, acquireExportSlot, exportSlotSnapshot, releaseExportSlot } from './export/slots';

/**
 * R10 回归：DOCX 导出闸门全局 2、单用户 1；批量与单本共用同一闸门。
 * 任何渲染失败都必须能释放槽位（由调用方 finally 保证），这里只验证闸门本身。
 */
describe('导出并发闸门', () => {
  beforeEach(() => {
    __resetExportSlots();
  });

  it('同一用户同时只能占一个槽', () => {
    expect(acquireExportSlot('u-1')).toBe(true);
    expect(acquireExportSlot('u-1')).toBe(false);
    releaseExportSlot('u-1');
    expect(acquireExportSlot('u-1')).toBe(true);
  });

  it('全局最多两个槽，第三个用户被拒绝', () => {
    expect(acquireExportSlot('u-1')).toBe(true);
    expect(acquireExportSlot('u-2')).toBe(true);
    expect(acquireExportSlot('u-3')).toBe(false);
    expect(exportSlotSnapshot()).toEqual({ active: 2, users: 2 });

    releaseExportSlot('u-1');
    expect(acquireExportSlot('u-3')).toBe(true);
  });

  it('释放未知用户不会把计数减成负数', () => {
    releaseExportSlot('u-ghost');
    expect(exportSlotSnapshot()).toEqual({ active: 0, users: 0 });
  });

  it('全部释放后回到空闲状态', () => {
    acquireExportSlot('u-1');
    acquireExportSlot('u-2');
    releaseExportSlot('u-1');
    releaseExportSlot('u-2');
    expect(exportSlotSnapshot()).toEqual({ active: 0, users: 0 });
  });
});
