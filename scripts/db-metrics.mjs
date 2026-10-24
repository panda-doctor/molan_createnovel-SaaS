/**
 * SQLite 容量与延迟指标（Postgres 暂缓期的巡检脚本）。
 *
 * 输出：库大小、WAL 大小、备份年龄、写锁获取 p95、SQLITE_BUSY 次数、任务积压。
 * 超过阈值时以非零退出码结束，便于 cron / 值班告警。
 *
 * 用法：
 *   node scripts/db-metrics.mjs
 *   node scripts/db-metrics.mjs --json
 *   node scripts/db-metrics.mjs --db .data/novel.db --samples 30
 *
 * 阈值（可用参数覆盖）：
 *   --max-size-mb 5120     单库上限 5GB
 *   --max-write-p95 50     写锁 p95 超过 50ms
 *   --max-busy-ratio 0.1   SQLITE_BUSY 比例超过 0.1%
 *   --max-backlog 50       生成任务或邮件积压超过 50
 *   --max-backup-age-h 36  备份超过 36 小时视为过期
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const argv = process.argv.slice(2);

function argValue(flag, fallback) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : fallback;
}

const dbPath = resolve(argValue('--db', process.env.DATABASE_PATH ?? '.data/novel.db'));
const samples = Math.max(5, Number(argValue('--samples', '20')));
const json = argv.includes('--json');
const thresholds = {
  maxSizeMb: Number(argValue('--max-size-mb', '5120')),
  maxWriteP95: Number(argValue('--max-write-p95', '50')),
  maxBusyRatio: Number(argValue('--max-busy-ratio', '0.1')),
  maxBacklog: Number(argValue('--max-backlog', '50')),
  maxBackupAgeH: Number(argValue('--max-backup-age-h', '36')),
};

if (!existsSync(dbPath)) {
  console.error(`库文件不存在：${dbPath}`);
  process.exit(2);
}

const MB = 1024 * 1024;

function sizeOf(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function latestBackup() {
  const dir = join(dirname(dbPath), 'backups');
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((name) => name.startsWith('novel-') && name.endsWith('.db'))
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (files.length === 0) return null;
  const path = files[0];
  const stat = statSync(path);
  return { path, sizeBytes: stat.size, ageHours: (Date.now() - stat.mtimeMs) / 3600_000 };
}

/** 以 BEGIN IMMEDIATE 探测写锁获取延迟：只拿锁不写数据，随后立即回滚。 */
function probeWriteLock(db) {
  const timings = [];
  let busy = 0;
  for (let index = 0; index < samples; index += 1) {
    const started = performance.now();
    try {
      db.exec('BEGIN IMMEDIATE');
      timings.push(performance.now() - started);
      db.exec('ROLLBACK');
    } catch (error) {
      if (String(error.message).includes('SQLITE_BUSY')) busy += 1;
      try {
        db.exec('ROLLBACK');
      } catch {
        // 事务未开启时忽略
      }
    }
  }
  timings.sort((a, b) => a - b);
  const p95 = timings.length === 0 ? null : timings[Math.min(timings.length - 1, Math.ceil(timings.length * 0.95) - 1)];
  return { p95Ms: p95 === null ? null : Number(p95.toFixed(1)), busy, attempts: samples };
}

const db = new DatabaseSync(dbPath);
const mainBytes = sizeOf(dbPath);
const walBytes = sizeOf(`${dbPath}-wal`);
const backup = latestBackup();

let counts;
let latency;
try {
  const scalar = (sql) => db.prepare(sql).get()?.n ?? 0;
  counts = {
    users: scalar('SELECT COUNT(*) AS n FROM users'),
    books: scalar('SELECT COUNT(*) AS n FROM books'),
    chapters: scalar('SELECT COUNT(*) AS n FROM chapters'),
    jobsBacklog: scalar("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')"),
    mailBacklog: scalar("SELECT COUNT(*) AS n FROM mail_outbox WHERE status = 'queued'"),
    ordersOpen: scalar("SELECT COUNT(*) AS n FROM orders WHERE status = 'created'"),
    moderationLogs: scalar('SELECT COUNT(*) AS n FROM moderation_logs'),
  };
  latency = probeWriteLock(db);
} finally {
  db.close();
}

const busyRatio = latency.attempts === 0 ? 0 : (latency.busy / latency.attempts) * 100;
const sizeMb = Number((mainBytes / MB).toFixed(1));
const walMb = Number((walBytes / MB).toFixed(1));

const alerts = [];
if (sizeMb > thresholds.maxSizeMb) alerts.push(`库大小 ${sizeMb}MB 超过 ${thresholds.maxSizeMb}MB`);
if (latency.p95Ms !== null && latency.p95Ms > thresholds.maxWriteP95) {
  alerts.push(`写锁 p95 ${latency.p95Ms}ms 超过 ${thresholds.maxWriteP95}ms`);
}
if (busyRatio > thresholds.maxBusyRatio) alerts.push(`SQLITE_BUSY 比例 ${busyRatio.toFixed(2)}% 超过 ${thresholds.maxBusyRatio}%`);
if (counts.jobsBacklog > thresholds.maxBacklog) alerts.push(`生成任务积压 ${counts.jobsBacklog} 超过 ${thresholds.maxBacklog}`);
if (counts.mailBacklog > thresholds.maxBacklog) alerts.push(`邮件积压 ${counts.mailBacklog} 超过 ${thresholds.maxBacklog}`);
if (backup === null) {
  alerts.push('未找到备份文件');
} else if (backup.ageHours > thresholds.maxBackupAgeH) {
  alerts.push(`最新备份已 ${backup.ageHours.toFixed(1)} 小时未更新`);
}

const snapshot = {
  time: new Date().toISOString(),
  dbPath,
  sizeMb,
  walMb,
  backup: backup ? { ageHours: Number(backup.ageHours.toFixed(1)), sizeMb: Number((backup.sizeBytes / MB).toFixed(1)) } : null,
  write: { p95Ms: latency.p95Ms, busyRatio: Number(busyRatio.toFixed(2)), samples: latency.attempts },
  counts,
  thresholds,
  alerts,
};

if (json) {
  console.log(JSON.stringify(snapshot, null, 2));
} else {
  console.log(`库文件：${dbPath}`);
  console.log(`大小：${sizeMb} MB（WAL ${walMb} MB）`);
  console.log(`备份：${backup ? `${backup.ageHours.toFixed(1)} 小时前，${(backup.sizeBytes / MB).toFixed(1)} MB` : '无'}`);
  console.log(`写锁 p95：${latency.p95Ms ?? '-'} ms（样本 ${latency.attempts}，SQLITE_BUSY ${busyRatio.toFixed(2)}%）`);
  console.log(`任务：生成积压 ${counts.jobsBacklog}，邮件积压 ${counts.mailBacklog}，待支付订单 ${counts.ordersOpen}`);
  console.log(`数据量：${counts.users} 用户 / ${counts.books} 书 / ${counts.chapters} 章`);
  if (alerts.length === 0) {
    console.log('状态：正常');
  } else {
    for (const alert of alerts) console.error(`[ALERT] ${alert}`);
  }
}

process.exit(alerts.length > 0 ? 1 : 0);
