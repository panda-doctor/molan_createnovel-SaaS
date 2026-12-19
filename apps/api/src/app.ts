import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { existsSync, statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config';
import { exec, one } from './db';
import { requestIdOf, requestLogger } from './http';
import { authRouter, meRouter } from './routes/auth';
import { billingRouter } from './routes/billing';
import { credentialsRouter } from './routes/credentials';
import { booksRouter } from './routes/books';
import { profilesRouter } from './routes/profiles';
import { storyGraphRouter } from './routes/story-graph';
import { commercialRouter } from './routes/commercial';
import { chaptersRouter } from './routes/chapters';
import { jobsRouter } from './routes/jobs';
import { leadsRouter } from './routes/leads';
import { adminRouter } from './routes/admin';
import { logger } from './logger';
import { mailStatus } from './mailer';
import { outboxStats } from './mail-outbox';
import { moderationStatus } from './moderation';
import { captureException, initObservability, sentryStatus, setupSentryErrorHandler } from './observability';

/**
 * 构造 Express 应用但不监听端口。
 * 把「装配」与「启动」拆开，集成测试才能在随机端口上起一个真实实例，
 * 而不必关心 8787 是否已被开发服务器占用。
 */
/** 磁盘剩余低于该值就在健康检查里标 degraded（不判失败，便于提前干预） */
const MIN_FREE_DISK_MB = 200;

export function createApp(): express.Express {
  initObservability();
  const app = express();
  app.disable('x-powered-by');
  // 生产部署固定位于 Caddy 之后（deploy/Caddyfile）。不信任反向代理转发头时
  // req.ip 永远是 Caddy 的容器地址，按 IP 的限流（/api/leads）会退化成全站共享配额。
  // 本地直连与测试不启用，避免客户端自带 X-Forwarded-For 绕过限流。
  if (config.isProd) app.set('trust proxy', 1);
  // 追踪 ID 必须最先挂载：后续任何中间件报错都能带上同一个 requestId
  app.use(requestLogger());
  // 用户端与后台是两个来源：两边都要放进白名单，且必须带 credentials 才能传 Cookie
  const allowedOrigins = [config.webOrigin, config.adminOrigin].filter(Boolean);
  app.use(cors({ origin: allowedOrigins, credentials: true }));
  // 保留原始 body：微信回调验签必须对原始字节签名，不能依赖重新序列化
  app.use(express.json({
    limit: '1mb',
    verify: (req, _res, buffer) => {
      (req as unknown as { rawBody?: string }).rawBody = buffer.toString('utf8');
    },
  }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    let dbOk = true;
    let dbWriteOk = true;
    let diskFreeMb: number | null = null;
    let jobsBacklog = 0;
    try {
      one('SELECT 1 AS ok');
      // `SELECT 1` 是只读探测：文件系统只读或磁盘写满时它照样成功，
      // 而这两类恰恰是最该被健康检查发现的故障。这里做一次**幂等的真实写入**
      // （把 user_version 写回同值），失败即视为库不可写。
      try {
        const current = one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0;
        exec(`PRAGMA user_version = ${Number(current) || 0}`);
      } catch {
        dbWriteOk = false;
      }
      try {
        // Node 18+ 的 statfs：拿数据库所在卷的剩余空间
        const stats = statfsSync(dirname(config.dbPath));
        diskFreeMb = Math.round((stats.bavail * stats.bsize) / (1024 * 1024));
      } catch {
        diskFreeMb = null; // 拿不到就不据此判失败，只在响应里如实标注
      }
      jobsBacklog = one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')",
      )?.n ?? 0;
    } catch {
      dbOk = false;
    }
    const moderation = moderationStatus();
    const sentry = sentryStatus();
    const mail = mailStatus();
    const outbox = outboxStats();
    // 健康分两级：库不可读/不可写 → 503（监控依赖状态码告警）；
    // 磁盘剩余低于阈值 → 仍 200，但在 checks 里标 degraded，便于提前干预。
    const healthy = dbOk && dbWriteOk;
    const diskLow = diskFreeMb !== null && diskFreeMb < MIN_FREE_DISK_MB;
    res.status(healthy ? 200 : 503).json({
      ok: healthy,
      service: 'molan-api',
      version: '0.1.0',
      release: config.release,
      uptimeSeconds: Math.round(process.uptime()),
      time: new Date().toISOString(),
      checks: {
        db: dbOk ? 'ok' : 'error',
        dbWrite: dbWriteOk ? 'ok' : 'error',
        diskFreeMb,
        disk: diskLow ? 'degraded' : 'ok',
        jobsBacklog,
        moderation: moderation.configured ? moderation.provider : 'degraded',
        sentry: sentry.initialized ? 'on' : sentry.configured ? 'configured' : 'off',
        mail: mail.configured ? mail.transport : 'error',
        mailBacklog: outbox.queued,
        mailOldestMinutes: outbox.oldestQueuedMinutes,
      },
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/me', meRouter);
  app.use('/api/credentials', credentialsRouter);
  app.use('/api/profiles', profilesRouter);
  app.use('/api/books', storyGraphRouter);
  app.use('/api/books', commercialRouter);
  app.use('/api/books', booksRouter);
  app.use('/api/chapters', chaptersRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/leads', leadsRouter);
  app.use('/api/admin', adminRouter);

  // 生产：同域托管构建产物，避免额外 CORS/证书成本
  const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(webDist)) {
    app.use(express.static(webDist, { maxAge: '1h', index: false }));
    app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(join(webDist, 'index.html')));
  }

  app.use((req, res) => {
    res.status(404).json({ error: 'not_found', path: req.path });
  });

  // 统一错误中间件之前挂载：Sentry 捕获后继续交给下面的 JSON 响应
  setupSentryErrorHandler(app);

  app.use((error: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 500;
    const requestId = requestIdOf(res);
    if (status >= 500) {
      captureException(error, { requestId, route: res.req?.path });
      logger.error('unhandled_error', { requestId, message: error.message, stack: error.stack?.slice(0, 400) });
    } else {
      // 客户端错误（如 JSON 语法错误）不写 error 级别，避免污染告警
      logger.warn('bad_request', { requestId, status, type: error.type, message: error.message.slice(0, 200) });
    }
    res.status(status).json({
      error: status === 400 ? 'invalid_json' : status === 413 ? 'payload_too_large' : 'internal_error',
      message: status >= 500 ? '服务异常，请稍后重试' : '请求格式不正确',
      requestId,
    });
  });

  return app;
}
