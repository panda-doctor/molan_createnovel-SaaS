import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/** 清扫间隔：过期桶最多滞留一个间隔，避免随访问者数量单调增长。 */
const SWEEP_INTERVAL_MS = 60_000;
/** 桶数量上限：超过后每次建桶都触发清扫，防止突发流量把内存撑爆。 */
const MAX_BUCKETS = 10_000;

let lastSweepAt = 0;

/** 删除全部已过期桶，返回删除数量。 */
function sweepExpired(now: number): number {
  let removed = 0;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt < now) {
      buckets.delete(key);
      removed += 1;
    }
  }
  lastSweepAt = now;
  return removed;
}

/** 进程内滑动窗口限流。单机开发足够；多实例部署时换 Redis 版本（见 README）。 */
export function rateLimit(options: { windowMs: number; max: number; key?: (req: Request) => string }) {
  const { windowMs, max } = options;
  const keyOf = options.key ?? ((req: Request) => req.ip ?? 'unknown');

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = keyOf(req);
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt < now) {
      // 只在建桶路径上做惰性清扫，常规命中路径保持 O(1)
      if (buckets.size >= MAX_BUCKETS || now - lastSweepAt >= SWEEP_INTERVAL_MS) {
        sweepExpired(now);
        // 清扫后仍然超限：按插入顺序淘汰最旧的桶（等价于该 key 重新获得配额），保证内存有界
        while (buckets.size >= MAX_BUCKETS) {
          const oldest = buckets.keys().next();
          if (oldest.done) break;
          buckets.delete(oldest.value);
        }
      }
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    bucket.count += 1;
    if (bucket.count > max) {
      res.status(429).json({ error: 'rate_limited', message: '请求过于频繁，请稍后再试' });
      return;
    }
    next();
  };
}

/** 仅测试使用：清空全部桶并重置清扫计时。 */
export function __resetRateLimit(): void {
  buckets.clear();
  lastSweepAt = 0;
}

/** 仅测试使用：当前桶数量，用于断言清理行为。 */
export function __rateLimitBucketCount(): number {
  return buckets.size;
}

/** 仅测试使用：暴露上限常量，避免测试里硬编码魔数。 */
export const RATE_LIMIT_MAX_BUCKETS = MAX_BUCKETS;
