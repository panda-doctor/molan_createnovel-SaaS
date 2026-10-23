import type { NextFunction, Request, RequestHandler, Response } from 'express';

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
