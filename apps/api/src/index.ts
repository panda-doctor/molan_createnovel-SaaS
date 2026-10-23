import { createApp } from './app';
import { assertSecureConfig, config } from './config';
import { recoverStaleJobs } from './generation';
import { logger } from './logger';

// 生产环境默认密钥守卫必须在监听之前执行
assertSecureConfig();

const app = createApp();

// 上次进程退出时残留的 queued/running 任务在这里收敛
recoverStaleJobs();

app.listen(config.port, () => {
  logger.info('api_started', { port: config.port, mockFallback: true });
});
