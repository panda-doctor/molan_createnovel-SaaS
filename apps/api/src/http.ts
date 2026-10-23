import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { logger } from './logger';

/**
 * Express 4 不会捕获 async handler 的 rejected promise：
 * 未处理的 rejection 会让请求一直挂着直到客户端超时。
 * 所有 async 路由都必须用这个包装器，把异常转交给统一错误中间件。
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

/**
 * 请求级追踪 + 访问日志。
 *
 * - 透传调用方带来的 X-Request-Id（限制字符集，避免日志注入），否则生成 UUID；
 * - 记录方法、路径（去掉 query，避免 reset token 之类被写进日志）、状态码与耗时；
 * - 健康检查由探针高频调用，不写访问日志，避免把日志刷满。
 */
export function requestLogger(): RequestHandler {
  return (req, res, next) => {
    const incoming = req.header('x-request-id');
    const requestId = incoming && /^[A-Za-z0-9_-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path === '/api/health') return;
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      logger.info('http_request', {
        requestId,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        durationMs: Math.round(durationMs),
        ip: req.ip,
      });
    });

    next();
  };
}

/** 读取当前请求的追踪 ID，供错误响应与业务日志复用。 */
export function requestIdOf(res: Response): string {
  const value = res.locals.requestId;
  return typeof value === 'string' ? value : 'unknown';
}
