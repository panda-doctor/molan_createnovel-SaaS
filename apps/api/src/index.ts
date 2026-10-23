import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSecureConfig, config } from './config';
import { authRouter, meRouter } from './routes/auth';
import { credentialsRouter } from './routes/credentials';
import { booksRouter } from './routes/books';
import { chaptersRouter } from './routes/chapters';
import { jobsRouter } from './routes/jobs';
import { recoverStaleJobs } from './generation';
import { logger } from './logger';

assertSecureConfig();

const app = express();
app.disable('x-powered-by');
app.use(cors({ origin: config.webOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'molan-api', version: '0.1.0', time: new Date().toISOString() });
});

app.use('/api/auth', authRouter);
app.use('/api/me', meRouter);
app.use('/api/credentials', credentialsRouter);
app.use('/api/books', booksRouter);
app.use('/api/chapters', chaptersRouter);
app.use('/api/jobs', jobsRouter);

// 生产：同域托管构建产物，避免额外 CORS/证书成本
const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
if (existsSync(webDist)) {
  app.use(express.static(webDist, { maxAge: '1h', index: false }));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(join(webDist, 'index.html')));
}

app.use((req, res) => {
  res.status(404).json({ error: 'not_found', path: req.path });
});

app.use((error: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 500;
  if (status >= 500) {
    logger.error('unhandled_error', { message: error.message, stack: error.stack?.slice(0, 400) });
  } else {
    // 客户端错误（如 JSON 语法错误）不写 error 级别，避免污染告警
    logger.warn('bad_request', { status, type: error.type, message: error.message.slice(0, 200) });
  }
  res.status(status).json({
    error: status === 400 ? 'invalid_json' : status === 413 ? 'payload_too_large' : 'internal_error',
    message: status >= 500 ? '服务异常，请稍后重试' : '请求格式不正确',
  });
});

recoverStaleJobs();

app.listen(config.port, () => {
  logger.info('api_started', { port: config.port, mockFallback: true });
});
