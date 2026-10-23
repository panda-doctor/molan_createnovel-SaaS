import type { NextFunction, Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RATE_LIMIT_MAX_BUCKETS,
  __rateLimitBucketCount,
  __resetRateLimit,
  rateLimit,
} from './rate-limit';

interface FakeResponse {
  res: Response;
  statusCode: number | null;
  body: unknown;
}

/** 构造仅含限流所需字段的假 req/res，避免引入 supertest 依赖。 */
function fakeRequest(ip: string): Request {
  return { ip } as unknown as Request;
}

function fakeResponse(): FakeResponse {
  const state: FakeResponse = { statusCode: null, body: null, res: null as unknown as Response };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      state.body = payload;
      return this;
    },
  } as unknown as Response;
  state.res = res;
  return state;
}

function call(middleware: ReturnType<typeof rateLimit>, ip: string): FakeResponse {
  const response = fakeResponse();
  let passed = false;
  const next: NextFunction = () => {
    passed = true;
  };
  middleware(fakeRequest(ip), response.res, next);
  if (passed) response.statusCode = 200;
  return response;
}

describe('rateLimit', () => {
  beforeEach(() => {
    __resetRateLimit();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetRateLimit();
  });

  it('窗口内未超限时放行', () => {
    const middleware = rateLimit({ windowMs: 1000, max: 2 });
    expect(call(middleware, '1.1.1.1').statusCode).toBe(200);
    expect(call(middleware, '1.1.1.1').statusCode).toBe(200);
  });

  it('超出上限返回 429', () => {
    const middleware = rateLimit({ windowMs: 1000, max: 2 });
    call(middleware, '1.1.1.1');
    call(middleware, '1.1.1.1');
    const blocked = call(middleware, '1.1.1.1');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.body).toMatchObject({ error: 'rate_limited' });
  });

  it('窗口过期后重新计数', () => {
    const middleware = rateLimit({ windowMs: 1000, max: 1 });
    call(middleware, '1.1.1.1');
    expect(call(middleware, '1.1.1.1').statusCode).toBe(429);
    vi.advanceTimersByTime(1500);
    expect(call(middleware, '1.1.1.1').statusCode).toBe(200);
  });

  it('不同 key 互不影响', () => {
    const middleware = rateLimit({ windowMs: 1000, max: 1 });
    call(middleware, '1.1.1.1');
    expect(call(middleware, '2.2.2.2').statusCode).toBe(200);
  });

  it('过期桶会被清扫，桶数量不随访问者数量单调增长', () => {
    const middleware = rateLimit({ windowMs: 1000, max: 5, key: (req) => req.ip ?? 'unknown' });
    call(middleware, 'a');
    call(middleware, 'b');
    call(middleware, 'c');
    expect(__rateLimitBucketCount()).toBe(3);

    // 越过窗口与清扫间隔后新建桶，触发惰性清扫
    vi.advanceTimersByTime(120_000);
    call(middleware, 'd');
    expect(__rateLimitBucketCount()).toBe(1);
  });

  it('桶数量达到上限时淘汰最旧的桶', () => {
    const middleware = rateLimit({ windowMs: 600_000, max: 5 });
    for (let index = 0; index < RATE_LIMIT_MAX_BUCKETS; index += 1) {
      call(middleware, `ip-${index}`);
    }
    expect(__rateLimitBucketCount()).toBe(RATE_LIMIT_MAX_BUCKETS);

    // 全部桶都未过期，只能靠淘汰最旧条目维持有界
    call(middleware, 'overflow');
    expect(__rateLimitBucketCount()).toBeLessThanOrEqual(RATE_LIMIT_MAX_BUCKETS);
  });
});
