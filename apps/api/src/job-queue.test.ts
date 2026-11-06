import { beforeEach, describe, expect, it } from 'vitest';
import { __resetQueueForTests, enqueueJob, planRank, queueSnapshot, setQueueConcurrency } from './job-queue';

/**
 * 任务调度的三条保证：
 *   1. 并发上限真的生效（改造前是入队即执行、无上限）；
 *   2. 高优先级先跑，但**不抢占**正在执行的任务；
 *   3. 任务抛错也必定释放槽位（否则队列会被一个坏任务永久卡死）。
 */

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** 造一个"手动可控结束"的任务 */
function makeTask(order: string[], release: Record<string, () => void>, id: string): () => Promise<void> {
  return () => new Promise<void>((resolve) => {
    order.push(id);
    release[id] = resolve;
  });
}

beforeEach(() => {
  __resetQueueForTests();
});

describe('并发上限', () => {
  it('同时运行数不超过上限，完成后自动派发下一个', async () => {
    setQueueConcurrency(2);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    for (const id of ['a', 'b', 'c']) enqueueJob(id, 0, makeTask(order, release, id));

    expect(order).toEqual(['a', 'b']);
    expect(queueSnapshot().running.sort()).toEqual(['a', 'b']);
    expect(queueSnapshot().pending.map((entry) => entry.jobId)).toEqual(['c']);

    release.a();
    await tick();
    expect(order).toEqual(['a', 'b', 'c']);
    expect(queueSnapshot().running).toEqual(['b', 'c']);

    release.b();
    release.c();
    await tick();
    expect(queueSnapshot().running).toEqual([]);
    expect(queueSnapshot().pending).toEqual([]);
  });

  it('上限为 1 时严格串行', async () => {
    setQueueConcurrency(1);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    enqueueJob('a', 0, makeTask(order, release, 'a'));
    enqueueJob('b', 0, makeTask(order, release, 'b'));
    expect(order).toEqual(['a']);
    release.a();
    await tick();
    expect(order).toEqual(['a', 'b']);
    release.b();
    await tick();
  });
});

describe('优先级', () => {
  it('高优先级后入队也先跑，但不抢占正在执行的任务', async () => {
    setQueueConcurrency(1);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    enqueueJob('trial', planRank('trial'), makeTask(order, release, 'trial'));
    enqueueJob('studio', planRank('studio'), makeTask(order, release, 'studio'));

    // 已经在跑的不被打断（不抢占）
    expect(order).toEqual(['trial']);
    release.trial();
    await tick();
    expect(order).toEqual(['trial', 'studio']);
    release.studio();
    await tick();
  });

  it('工作室 > 创作者 > 试用，同优先级按入队顺序（不饿死先来的）', async () => {
    setQueueConcurrency(1);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    // 先占住唯一的槽位
    enqueueJob('running', 0, makeTask(order, release, 'running'));
    enqueueJob('trial-1', planRank('trial'), makeTask(order, release, 'trial-1'));
    enqueueJob('creator-1', planRank('creator'), makeTask(order, release, 'creator-1'));
    enqueueJob('studio-1', planRank('studio'), makeTask(order, release, 'studio-1'));
    enqueueJob('studio-2', planRank('studio'), makeTask(order, release, 'studio-2'));
    enqueueJob('creator-2', planRank('creator'), makeTask(order, release, 'creator-2'));

    release.running();
    await tick();
    expect(order[1]).toBe('studio-1');

    release['studio-1']();
    await tick();
    expect(order[2]).toBe('studio-2');

    release['studio-2']();
    await tick();
    expect(order[3]).toBe('creator-1');

    release['creator-1']();
    await tick();
    expect(order[4]).toBe('creator-2');

    release['creator-2']();
    await tick();
    expect(order[5]).toBe('trial-1');
    release['trial-1']();
    await tick();
  });

  it('planRank 按方案映射，未知方案按最低优先级', () => {
    expect(planRank('studio')).toBe(2);
    expect(planRank('creator')).toBe(1);
    expect(planRank('trial')).toBe(0);
    expect(planRank(null)).toBe(0);
    expect(planRank('unknown')).toBe(0);
  });
});

describe('同书串行', () => {
  it('同一本书同时只跑一个任务，不同书可以并行', async () => {
    setQueueConcurrency(2);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    enqueueJob('a', 0, makeTask(order, release, 'a'), 'book-1');
    enqueueJob('b', 0, makeTask(order, release, 'b'), 'book-1');
    enqueueJob('c', 0, makeTask(order, release, 'c'), 'book-2');

    // a 和 c 可以并行；b 被同书的 a 阻塞。
    expect(order.sort()).toEqual(['a', 'c']);
    expect(queueSnapshot().pending.map((entry) => entry.jobId)).toEqual(['b']);

    release.a();
    await tick();
    expect(order.sort()).toEqual(['a', 'b', 'c']);

    release.b();
    release.c();
    await tick();
    expect(queueSnapshot().running).toEqual([]);
  });
});

describe('健壮性', () => {
  it('同一个 jobId 重复入队被忽略（恢复流程与正常入队不会跑两遍）', async () => {
    setQueueConcurrency(1);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    enqueueJob('a', 0, makeTask(order, release, 'a'));
    enqueueJob('a', 0, makeTask(order, release, 'a'));
    expect(order).toEqual(['a']);
    expect(queueSnapshot().pending).toHaveLength(0);
    release.a();
    await tick();
  });

  it('任务抛错也会释放槽位，队列不会被永久卡死', async () => {
    setQueueConcurrency(1);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    enqueueJob('boom', 0, async () => {
      order.push('boom');
      throw new Error('任务内部炸了');
    });
    enqueueJob('next', 0, makeTask(order, release, 'next'));

    await tick();
    expect(order).toEqual(['boom', 'next']);
    release.next();
    await tick();
    expect(queueSnapshot().running).toEqual([]);
  });

  it('运行中的任务不在 pending 里重复出现', async () => {
    setQueueConcurrency(2);
    const order: string[] = [];
    const release: Record<string, () => void> = {};
    enqueueJob('a', 0, makeTask(order, release, 'a'));
    expect(queueSnapshot().pending.some((entry) => entry.jobId === 'a')).toBe(false);
    release.a();
    await tick();
  });
});