/**
 * 日志与事件保留期。
 *
 * 问题：`llm_calls` / `events` / `notifications` / `generation_logs` 一直无上限增长。
 * 这些表不是正文，可长期留着对排查有价值，但不能无限堆——否则单文件 SQLite 迟早被历史噪声撑大，
 * 备份体积、启动时间、PRAGMA optimize 的耗时都会跟着涨。
 *
 * 设计取舍：
 *   - 默认**真删**（保留期不生效比删多了更危险），但可用 `RETENTION_DRY_RUN=1` 只统计不删；
 *   - 保留期都可用环境变量覆盖，默认值偏保守（日志类 30/90 天）；
 *   - 通知只删**已读**的——未读通知是用户还没看到的信息，不该被清理；
 *   - 每张表单次最多删 `batchLimit` 行（默认 5 万），避免一个长事务卡住写锁。
 */
import { exec, one } from './db';
import { logger } from './logger';

export interface RetentionConfig {
  /** llm_calls 保留天数 */
  llmCallDays: number;
  /** events 保留天数 */
  eventDays: number;
  /** 已读通知保留天数 */
  notificationDays: number;
  /** generation_logs 保留天数（额度账本，保留久一点） */
  generationLogDays: number;
  /** 单表单次删除上限 */
  batchLimit: number;
  /** 只统计不删除 */
  dryRun: boolean;
}

const DEFAULTS = {
  llmCallDays: 30,
  eventDays: 90,
  notificationDays: 30,
  generationLogDays: 90,
  batchLimit: 50_000,
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

export function retentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  return {
    llmCallDays: positiveInt(env.RETENTION_LLM_DAYS, DEFAULTS.llmCallDays),
    eventDays: positiveInt(env.RETENTION_EVENT_DAYS, DEFAULTS.eventDays),
    notificationDays: positiveInt(env.RETENTION_NOTIFICATION_DAYS, DEFAULTS.notificationDays),
    generationLogDays: positiveInt(env.RETENTION_GENERATION_LOG_DAYS, DEFAULTS.generationLogDays),
    batchLimit: positiveInt(env.RETENTION_BATCH_LIMIT, DEFAULTS.batchLimit),
    dryRun: env.RETENTION_DRY_RUN === '1' || env.RETENTION_DRY_RUN === 'true',
  };
}

export interface PurgeReport {
  table: string;
  days: number;
  cutoff: string;
  /** 实际删除的行数；dryRun 时为"将会删除"的行数 */
  rows: number;
  dryRun: boolean;
}

function cutoffOf(days: number, nowMs: number): string {
  return new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * 清理单表：`created_at < cutoff`（可选附加条件，如"已读"）。
 * 只按 id 子查询删除并带上 LIMIT，避免一次锁太久。
 */
function purgeTable(args: {
  table: string;
  cutoff: string;
  limit: number;
  dryRun: boolean;
  extraWhere?: string;
}): number {
  const { table, cutoff, limit, dryRun, extraWhere = '' } = args;
  const where = `created_at < ?${extraWhere}`;

  if (dryRun) {
    return one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, cutoff)?.n ?? 0;
  }

  const before = one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, cutoff)?.n ?? 0;
  if (before === 0) return 0;

  exec(
    `DELETE FROM ${table} WHERE id IN (
       SELECT id FROM ${table} WHERE ${where} LIMIT ${Math.max(1, Math.trunc(limit))}
     )`,
    cutoff,
  );
  const after = one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, cutoff)?.n ?? 0;
  return before - after;
}

/** 按保留期清理四张表；返回每张表的统计（dryRun 下只统计不删）。 */
export function purgeExpired(
  overrides: Partial<RetentionConfig> = {},
  nowMs: number = Date.now(),
): PurgeReport[] {
  const config = { ...retentionConfig(), ...overrides };
  const plan = [
    { table: 'llm_calls', days: config.llmCallDays },
    { table: 'events', days: config.eventDays },
    { table: 'notifications', days: config.notificationDays, extraWhere: ' AND read = 1' },
    { table: 'generation_logs', days: config.generationLogDays },
  ];

  const reports: PurgeReport[] = [];
  for (const item of plan) {
    const cutoff = cutoffOf(item.days, nowMs);
    try {
      const rows = purgeTable({
        table: item.table, cutoff, limit: config.batchLimit, dryRun: config.dryRun, extraWhere: item.extraWhere,
      });
      reports.push({ table: item.table, days: item.days, cutoff, rows, dryRun: config.dryRun });
    } catch (error) {
      // 单表失败不能拖垮整个维护周期
      logger.warn('retention_purge_failed', {
        table: item.table, message: (error as Error).message.slice(0, 160),
      });
    }
  }

  const total = reports.reduce((sum, report) => sum + report.rows, 0);
  if (total > 0 || config.dryRun) {
    logger.info('retention_purged', { dryRun: config.dryRun, total, byTable: reports.map((r) => `${r.table}:${r.rows}`).join(',') });
  }
  return reports;
}