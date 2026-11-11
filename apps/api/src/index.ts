import { createApp } from './app';
import { assertSecureConfig, config } from './config';
import { resumeInterruptedCanonJobs } from './canon';
import { startDraftCleanup } from './draft-cleanup';
import { recoverStaleJobs } from './generation';
import { startJobWatchdog } from './job-watchdog';
import { startMailWorker } from './mail-worker';
import { startBillingMaintenance } from './billing/maintenance';
import { startDbMaintenance } from './db-maintenance';
import { logger } from './logger';

// 生产环境默认密钥守卫必须在监听之前执行
assertSecureConfig();

const app = createApp();

// 上次进程退出时残留的 queued/running 任务在这里收敛
recoverStaleJobs();
// canon 不占章节额度（不写 generation_logs），单独续跑
resumeInterruptedCanonJobs();
// 先收敛僵尸任务，再清理 24 小时内无人处理的失败草稿（之后每小时一次）
startDraftCleanup();
// SMTP 不可用时邮件留在 outbox 重试，不阻塞业务请求
startMailWorker();
// 关单、主动查单补偿与付费方案到期降级
startBillingMaintenance();
// running 任务超时看门狗：异常收口之外的最后一道保险，每分钟一轮
startJobWatchdog();
// SQLite 每日 PRAGMA optimize（Postgres 暂缓期的轻量维护）
startDbMaintenance();

app.listen(config.port, () => {
  logger.info('api_started', { port: config.port, mockFallback: true });
});
