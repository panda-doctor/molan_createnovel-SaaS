import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config';

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'trial',
  -- 手机号：新注册必填，仅做格式 + 唯一校验（不发短信）；历史账号可为 NULL
  phone TEXT,
  -- trial 账号的到期时间（注册时间 + 14 天）；creator/studio 为 NULL
  trial_ends_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cipher TEXT NOT NULL,
  last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  genre TEXT NOT NULL,
  platform TEXT NOT NULL,
  topic TEXT NOT NULL,
  core_setting TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  total_chapters INTEGER NOT NULL,
  volume_size INTEGER NOT NULL,
  words_per_chapter INTEGER NOT NULL,
  canon_json TEXT,
  volumes_json TEXT,
  -- 首次导出 TXT 的时间：免费版导出后不再允许重生成
  exported_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS volumes (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  volume_index INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT '',
  cliffhanger TEXT NOT NULL DEFAULT '',
  chapter_plan TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'planned',
  UNIQUE (book_id, volume_index)
);

CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  volume_index INTEGER NOT NULL,
  chapter_index INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned',
  qc_json TEXT,
  review_json TEXT,
  metrics_json TEXT,
  rounds INTEGER NOT NULL DEFAULT 0,
  human_edited INTEGER NOT NULL DEFAULT 0,
  -- 1 表示正文已改但摘要还是旧的，需要重算（改稿/回滚置位，重算成功清零）
  summary_stale INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (book_id, chapter_index)
);

CREATE TABLE IF NOT EXISTS chapter_versions (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  source TEXT NOT NULL,
  content TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (chapter_id, version_no)
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  -- 单章任务（type='chapter'）用 chapter_index 定位；整卷任务为 NULL
  type TEXT NOT NULL,
  volume_index INTEGER NOT NULL DEFAULT 0,
  chapter_index INTEGER,
  status TEXT NOT NULL DEFAULT 'queued',
  total INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  error TEXT,
  -- 失败章节明细：[{ chapterIndex, message, at }]，只保留最近 20 条
  failures TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT,
  chapter_index INTEGER,
  model TEXT NOT NULL,
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  completion_chars INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  name TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  company TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'landing',
  created_at TEXT NOT NULL
);

-- 生成额度台账：入队时写 reserved 占额，成功置 done，失败置 failed 释放额度。
-- day 为东八区自然日（YYYY-MM-DD），kind 区分新章 new 与重生成 regen。
CREATE TABLE IF NOT EXISTS generation_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_index INTEGER,
  kind TEXT NOT NULL,
  day TEXT NOT NULL,
  job_id TEXT,
  status TEXT NOT NULL DEFAULT 'reserved',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_generation_logs_quota
  ON generation_logs(user_id, book_id, day, kind, status);
CREATE INDEX IF NOT EXISTS idx_generation_logs_job
  ON generation_logs(job_id);
CREATE INDEX IF NOT EXISTS idx_generation_logs_chapter
  ON generation_logs(book_id, chapter_index, kind, status);

-- 一次性令牌：邮箱验证与密码重置。库里只存 sha256(token)，原文只在邮件链接中出现
CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_tokens_user
  ON auth_tokens(user_id, kind);
`);

// 轻量迁移：老库补 plan 列（新库建表时已包含）
try {
  db.exec("ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'trial'");
} catch {
  /* 列已存在 */
}

// 轻量迁移：老库补邮箱验证时间（NULL 表示未验证）
try {
  db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：老库补任务章号（单章重生成用）
try {
  db.exec('ALTER TABLE jobs ADD COLUMN chapter_index INTEGER');
} catch {
  /* 列已存在 */
}

// 轻量迁移：老库补摘要过期标记（改稿/回滚后置 1，重算成功清零）
try {
  db.exec('ALTER TABLE chapters ADD COLUMN summary_stale INTEGER NOT NULL DEFAULT 0');
} catch {
  /* 列已存在 */
}

// 轻量迁移：老库补失败章节明细（此前只有 jobs.failed 计数）
try {
  db.exec("ALTER TABLE jobs ADD COLUMN failures TEXT NOT NULL DEFAULT '[]'");
} catch {
  /* 列已存在 */
}

// 轻量迁移：手机号与试用期（新注册必填手机号；trial 到期时间）
try {
  db.exec('ALTER TABLE users ADD COLUMN phone TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE users ADD COLUMN trial_ends_at TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：书籍首次导出时间（免费版导出后禁用重生成）
try {
  db.exec('ALTER TABLE books ADD COLUMN exported_at TEXT');
} catch {
  /* 列已存在 */
}

// 手机号唯一：历史账号 phone 为 NULL，不参与唯一约束
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL');

// 老 trial 账号按注册时间回填 14 天试用期；creator/studio 不设到期时间
const legacyTrialUsers = db
  .prepare("SELECT id, created_at FROM users WHERE plan = 'trial' AND trial_ends_at IS NULL")
  .all() as Array<{ id: string; created_at: string }>;
for (const row of legacyTrialUsers) {
  const started = new Date(row.created_at).getTime();
  const endsAt = new Date((Number.isFinite(started) ? started : Date.now()) + 14 * 86400_000).toISOString();
  db.prepare('UPDATE users SET trial_ends_at = ? WHERE id = ?').run(endsAt, row.id);
}

// 索引必须在补列之后创建：老库直接建带 chapter_index 的索引会因缺列而启动失败。
// 整卷任务与单章任务去重口径不同，拆成两条部分唯一索引。
db.exec(`
DROP INDEX IF EXISTS idx_jobs_active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_active
  ON jobs(book_id, volume_index, type)
  WHERE status IN ('queued', 'running') AND type <> 'chapter';

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_chapter_active
  ON jobs(book_id, chapter_index, type)
  WHERE status IN ('queued', 'running') AND type = 'chapter';
`);

export const now = () => new Date().toISOString();
export const uid = () => randomUUID();

export function one<T>(sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}

export function many<T>(sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}

export function exec(sql: string, ...params: unknown[]): void {
  db.prepare(sql).run(...(params as never[]));
}

/** 执行写操作并返回受影响行数，用于乐观锁的条件更新。 */
export function run(sql: string, ...params: unknown[]): number {
  const result = db.prepare(sql).run(...(params as never[]));
  return Number(result.changes);
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function logEvent(userId: string | null, name: string, props: Record<string, unknown> = {}): void {
  exec(
    'INSERT INTO events (id, user_id, name, props, created_at) VALUES (?, ?, ?, ?, ?)',
    uid(),
    userId,
    name,
    JSON.stringify(props),
    now(),
  );
}
