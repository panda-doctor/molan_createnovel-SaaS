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
-- 单写者：等待写锁最多 5 秒，避免瞬时并发直接抛 SQLITE_BUSY
PRAGMA busy_timeout = 5000;
-- WAL 下 NORMAL 已能保证崩溃一致性，显著减少 fsync 次数
PRAGMA synchronous = NORMAL;
-- 每 1000 页自动 checkpoint，防止 WAL 无限膨胀
PRAGMA wal_autocheckpoint = 1000;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'trial',
  -- active | disabled：停用后每请求查库校验，已签发的会话立即失效
  status TEXT NOT NULL DEFAULT 'active',
  -- 会话纪元：登出 / 重置密码 / 停用时自增，已签发的旧 Cookie 立即作废
  session_epoch INTEGER NOT NULL DEFAULT 0,
  -- 内部账号：1 = 绕过方案/额度限制（只能由运维脚本设置，不开放 HTTP 修改）
  unlimited INTEGER NOT NULL DEFAULT 0,
  -- 账号域：customer=普通客户；super=内部超级账号（后台用户管理不可见）
  account_kind TEXT NOT NULL DEFAULT 'customer' CHECK (account_kind IN ('customer', 'super')),
  -- 手机号：新注册必填，仅做格式 + 唯一校验（不发短信）；历史账号可为 NULL
  phone TEXT,
  -- trial 账号的到期时间（注册时间 + 14 天）；creator/studio 为 NULL
  trial_ends_at TEXT,
  -- 用户同意当前协议的时间；历史账号为 NULL，可在合规页补签
  terms_accepted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cipher TEXT NOT NULL,
  last4 TEXT NOT NULL,
  -- 预置厂商 id（deepseek/siliconflow/...）；旧数据视为 deepseek
  provider TEXT NOT NULL DEFAULT 'deepseek',
  -- 用户选择的模型；NULL 使用厂商默认模型
  model TEXT,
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
  -- 模型产出但结构不合格、被保留下来供人工修补的半成品设定卡（canon_json 仍为空时才有值）
  canon_draft_json TEXT,
  -- 文风预设 id（packages/engine/src/style.ts）；NULL 视为 default
  style_preset TEXT,
  -- 首次导出 TXT 的时间：免费版导出后不再允许重生成
  exported_at TEXT,
  -- 建书幂等键：同一用户重复提交只产生一本书
  client_token TEXT,
  -- 故事进度画布：节点坐标 + 手动连线（JSON；NULL 时前端自动布局）
  story_graph_json TEXT,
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
  -- 结构化章节节拍（JSON；旧卷为空时回落到 chapter_plan 字符串）
  chapter_beats TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  -- 蓝图来源：llm | demo | manual | unknown；生成失败时 blueprint_error 记录原因
  blueprint_source TEXT NOT NULL DEFAULT 'unknown',
  blueprint_error TEXT,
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
  -- 人工打回原因；批准或重新提交后清空
  review_note TEXT,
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
  -- 机器可读的失败分类：llm_auth / llm_rate_limit / llm_timeout / llm_upstream /
  -- llm_empty / llm_unknown / canon_invalid / book_missing / interrupted
  error_code TEXT,
  -- 失败章节明细：[{ chapterIndex, message, at }]，只保留最近 20 条
  failures TEXT NOT NULL DEFAULT '[]',
  -- 可恢复任务的阶段快照（canon 用）：{"phase":"generated"}；无进度为 NULL
  resume_state TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  -- 站内跳转地址；历史数据为 NULL，前端只接受 /app/ 开头
  link TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  job_id TEXT,
  chapter_index INTEGER,
  model TEXT NOT NULL,
  -- 厂商 id（deepseek/siliconflow/...）；历史数据与 mock 为 NULL/‘mock’
  provider TEXT,
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  completion_chars INTEGER NOT NULL DEFAULT 0,
  -- 厂商返回的 usage；缺失时按字符估算并置 usage_estimated=1
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  -- 估算费用（微元：1 元 = 1,000,000）；未知模型为 NULL，不伪造价格
  cost_micros INTEGER,
  usage_estimated INTEGER NOT NULL DEFAULT 0,
  -- 本次调用的结束原因 / 失败分类 / 尝试次数 / 思考内容长度（只记长度，不落内容）
  finish_reason TEXT,
  error_code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  reasoning_chars INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- 可覆盖的提示词文本段：只追加不修改，回滚 = 切 is_active（见 apps/api/src/prompt-store.ts）
CREATE TABLE IF NOT EXISTS prompt_segments (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  version INTEGER NOT NULL,
  body_cipher TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  chars INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(key, version)
);

-- 卷级概要：跨卷长程记忆，每卷一条（供后续卷注入，防跨卷重演）
CREATE TABLE IF NOT EXISTS volume_summaries (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  volume_index INTEGER NOT NULL,
  summary TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'compressed',
  chars INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(book_id, volume_index)
);

-- 人物状态时间线：逐卷一行，只记本卷实际发生变化的人物（从卷概要的结构化输出落库）
CREATE TABLE IF NOT EXISTS character_states (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  character_id TEXT NOT NULL,
  volume_index INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(book_id, character_id, volume_index)
);

-- 提示词 A/B 评测记录：存可比变量 + 指标 + 可选样本（默认不存正文）
CREATE TABLE IF NOT EXISTS prompt_eval_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  -- 旧 prompt-eval（段 A/B）用 book_id；target/blind 评测没有"书"，用 case_id/dataset_id
  book_id TEXT,
  segment_key TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT 'canon',
  case_id TEXT,
  dataset_id TEXT,
  baseline_json TEXT NOT NULL,
  candidate_json TEXT NOT NULL,
  variables_json TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  samples_json TEXT,
  samples_kept INTEGER NOT NULL DEFAULT 0,
  actor TEXT NOT NULL DEFAULT '',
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
  -- open | resolved | ignored：后台处理状态
  status TEXT NOT NULL DEFAULT 'open',
  handled_by TEXT,
  handled_at TEXT,
  resolution TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_chapter
  ON feedback(chapter_id, created_at);

-- 支付订单：金额与方案由服务端价目表决定，out_trade_no 唯一防重复下单
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  period_months INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  channel TEXT NOT NULL DEFAULT 'wechat_native',
  out_trade_no TEXT NOT NULL UNIQUE,
  transaction_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'created',
  refund_status TEXT NOT NULL DEFAULT 'none',
  refund_amount_cents INTEGER,
  refund_reason TEXT,
  refunded_at TEXT,
  refund_id TEXT,
  code_url TEXT,
  paid_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_user
  ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status
  ON orders(status, created_at);

-- 支付审计：回调、履约、对账差异都写这里，便于资金追溯
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  user_id TEXT,
  event TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_events_order
  ON billing_events(order_id, created_at);

-- 邮件发件箱：入队即返回，worker 指数退避重试；dedupe_key 防重复发送
CREATE TABLE IF NOT EXISTS mail_outbox (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL,
  html_body TEXT,
  kind TEXT NOT NULL,
  dedupe_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_mail_outbox_due
  ON mail_outbox(status, next_attempt_at);

-- 内容审核留痕：只存文本哈希与分类，不存原文与 prompt
CREATE TABLE IF NOT EXISTS moderation_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  -- 可选的上下文：正文/改稿可精确到章节，生成任务可精确到 job；旧数据为 NULL
  chapter_id TEXT,
  job_id TEXT,
  scene TEXT NOT NULL,
  provider TEXT NOT NULL,
  decision TEXT NOT NULL,
  categories TEXT NOT NULL DEFAULT '[]',
  text_hash TEXT NOT NULL,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  degraded INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_moderation_logs_user
  ON moderation_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_moderation_logs_scene
  ON moderation_logs(scene, created_at);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  company TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'landing',
  -- new | contacted | converted | ignored：后台跟进状态
  status TEXT NOT NULL DEFAULT 'new',
  notes TEXT NOT NULL DEFAULT '',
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

-- 后台补额度：按用户/书/自然日增量授予，PLAN_LIMITS 仍是基础口径
CREATE TABLE IF NOT EXISTS quota_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  chapters INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quota_grants_lookup
  ON quota_grants(user_id, book_id, day);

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

-- 管理后台账号：与 C 端 users 完全分离。
-- 运营/客服不是付费用户，混进 users 会污染留存、额度与账单统计。
CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  -- super_admin | ops | support | finance（角色→权限映射在代码里，见 admin/permissions.ts）
  role TEXT NOT NULL,
  -- active | disabled：禁用后立即失效（每次请求都查库校验）
  status TEXT NOT NULL DEFAULT 'active',
  -- 会话纪元：登出/改密码时自增，使已签发的旧 token 立即失效（无状态会话的唯一吊销手段）
  session_epoch INTEGER NOT NULL DEFAULT 0,
  -- 首登待改密：超管创建时未指定密码（由系统生成一次性初始密码）则置 1，本人改密成功后清零
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL
);

-- 管理员操作审计：写操作留痕。资金与权限类操作与业务写入同事务，避免"业务改了但没留痕"。
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  reason TEXT NOT NULL DEFAULT '',
  ip TEXT,
  ua TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created
  ON admin_audit_logs(created_at);

CREATE INDEX IF NOT EXISTS idx_admin_audit_target
  ON admin_audit_logs(target_type, target_id);
`);

// 轻量迁移：老库补 plan 列（新库建表时已包含）
try {
  db.exec("ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'trial'");
} catch {
  /* 列已存在 */
}

// 轻量迁移：开发期间 admin_users 可能已按旧结构建过，补会话纪元列
try {
  db.exec('ALTER TABLE admin_users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0');
} catch {
  /* 列已存在或表尚未创建 */
}

// 轻量迁移：老库补「首登待改密」标记；旧账号按 0（无需强制改密）处理
try {
  db.exec('ALTER TABLE admin_users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
} catch {
  /* 列已存在或表尚未创建 */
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

// 轻量迁移：canon 入队后的阶段快照，供重启续跑判断进度
try {
  db.exec('ALTER TABLE jobs ADD COLUMN resume_state TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：卷蓝图来源与失败原因（区分 AI 生成 / 演示 / 手动 / 占位）
for (const ddl of [
  "ALTER TABLE volumes ADD COLUMN blueprint_source TEXT NOT NULL DEFAULT 'unknown'",
  'ALTER TABLE volumes ADD COLUMN blueprint_error TEXT',
  'ALTER TABLE volumes ADD COLUMN chapter_beats TEXT',
]) {
  try {
    db.exec(ddl);
  } catch {
    /* 列已存在 */
  }
}

// 轻量迁移：llm_calls 补厂商 / token / 估算费用（P1-A 成本透明）；历史行保持 NULL
for (const ddl of [
  'ALTER TABLE llm_calls ADD COLUMN provider TEXT',
  'ALTER TABLE llm_calls ADD COLUMN prompt_tokens INTEGER',
  'ALTER TABLE llm_calls ADD COLUMN completion_tokens INTEGER',
  'ALTER TABLE llm_calls ADD COLUMN cost_micros INTEGER',
  'ALTER TABLE llm_calls ADD COLUMN usage_estimated INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE llm_calls ADD COLUMN finish_reason TEXT',
  'ALTER TABLE llm_calls ADD COLUMN error_code TEXT',
  'ALTER TABLE llm_calls ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE llm_calls ADD COLUMN reasoning_chars INTEGER',
]) {
  try {
    db.exec(ddl);
  } catch {
    /* 列已存在 */
  }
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

// 轻量迁移：建书幂等键（同一用户重复提交只产生一本书）
try {
  db.exec('ALTER TABLE books ADD COLUMN client_token TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：任务失败分类（前端据此给可操作的提示）
try {
  db.exec('ALTER TABLE jobs ADD COLUMN error_code TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：AI 生成标识（合规留痕与导出声明）
try {
  db.exec('ALTER TABLE chapters ADD COLUMN ai_generated INTEGER NOT NULL DEFAULT 0');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE chapters ADD COLUMN ai_label_version TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE chapters ADD COLUMN ai_model TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE generation_logs ADD COLUMN ai_model TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE generation_logs ADD COLUMN ai_label_version TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：多厂商 Key（旧行默认 DeepSeek）
try {
  db.exec("ALTER TABLE api_keys ADD COLUMN provider TEXT NOT NULL DEFAULT 'deepseek'");
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE api_keys ADD COLUMN model TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：任务完成邮件开关（默认开启，作者可在设置页关闭）
try {
  db.exec('ALTER TABLE users ADD COLUMN email_notify_jobs INTEGER NOT NULL DEFAULT 1');
} catch {
  /* 列已存在 */
}

// 轻量迁移：付费方案到期时间；NULL 表示试用或未购买
try {
  db.exec('ALTER TABLE users ADD COLUMN plan_expires_at TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：后台人工退款登记。status 仍是支付状态，退款单独一列，避免覆盖 paid/fulfilled。
try {
  db.exec("ALTER TABLE orders ADD COLUMN refund_status TEXT NOT NULL DEFAULT 'none'");
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE orders ADD COLUMN refund_amount_cents INTEGER');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE orders ADD COLUMN refund_reason TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE orders ADD COLUMN refunded_at TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE orders ADD COLUMN refund_id TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：审核日志补章节/任务上下文；历史行保持 NULL
try {
  db.exec('ALTER TABLE moderation_logs ADD COLUMN chapter_id TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE moderation_logs ADD COLUMN job_id TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：反馈处理状态与结论
for (const sql of [
  "ALTER TABLE feedback ADD COLUMN status TEXT NOT NULL DEFAULT 'open'",
  'ALTER TABLE feedback ADD COLUMN handled_by TEXT',
  'ALTER TABLE feedback ADD COLUMN handled_at TEXT',
  'ALTER TABLE feedback ADD COLUMN resolution TEXT',
]) {
  try {
    db.exec(sql);
  } catch {
    /* 列已存在 */
  }
}

// 轻量迁移：线索跟进状态与备注
for (const sql of [
  "ALTER TABLE leads ADD COLUMN status TEXT NOT NULL DEFAULT 'new'",
  "ALTER TABLE leads ADD COLUMN notes TEXT NOT NULL DEFAULT ''",
]) {
  try {
    db.exec(sql);
  } catch {
    /* 列已存在 */
  }
}

// 同一用户同时只允许一个待支付订单：并发下单由数据库兜底。
// 老库可能已有重复记录，先保留最新一单，再建部分唯一索引。
try {
  db.exec(`
    UPDATE orders SET status = 'cancelled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE status = 'created' AND EXISTS (
      SELECT 1 FROM orders newer
      WHERE newer.user_id = orders.user_id
        AND newer.status = 'created'
        AND (newer.created_at > orders.created_at
          OR (newer.created_at = orders.created_at AND newer.rowid > orders.rowid))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_open
      ON orders(user_id) WHERE status = 'created';
  `);
} catch {
  // 索引已存在或清理失败时不阻塞启动；下单路由仍会串行取消旧单
}

// 轻量迁移：章节打回原因与通知站内跳转
try {
  db.exec('ALTER TABLE chapters ADD COLUMN review_note TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE notifications ADD COLUMN link TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：协议同意留痕（NULL 表示历史账号未记录，可在合规页补签）
try {
  db.exec('ALTER TABLE users ADD COLUMN terms_accepted_at TEXT');
} catch {
  /* 列已存在 */
}

// Writing Profile Engine V1.0：全部为加法迁移；老书保持 NULL = legacy，不自动套用新画像。
for (const sql of [
  'ALTER TABLE books ADD COLUMN writing_profile_json TEXT',
  'ALTER TABLE books ADD COLUMN writing_profile_version TEXT',
  'ALTER TABLE books ADD COLUMN writing_profile_hash TEXT',
  'ALTER TABLE books ADD COLUMN writing_profile_source TEXT',
  'ALTER TABLE chapters ADD COLUMN writing_profile_json TEXT',
  'ALTER TABLE chapters ADD COLUMN writing_profile_hash TEXT',
  'ALTER TABLE chapters ADD COLUMN genre_profile_version TEXT',
  'ALTER TABLE chapters ADD COLUMN style_profile_version TEXT',
  "ALTER TABLE chapters ADD COLUMN pacing_profile_version TEXT",
  'ALTER TABLE chapters ADD COLUMN assembler_version TEXT',
  'ALTER TABLE jobs ADD COLUMN writing_profile_json TEXT',
  'ALTER TABLE jobs ADD COLUMN writing_profile_hash TEXT',
]) {
  try {
    db.exec(sql);
  } catch {
    /* 列已存在 */
  }
}

// 商业质量评价 / 投稿反馈 / 画像变更日志（P3 预留，只增不改）
db.exec(`
CREATE TABLE IF NOT EXISTS commercial_reviews (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  review_type TEXT NOT NULL DEFAULT 'ai',
  review_scope TEXT NOT NULL DEFAULT 'opening',
  rubric_version TEXT NOT NULL DEFAULT 'v1',
  score_json TEXT NOT NULL DEFAULT '{}',
  issues_json TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_commercial_reviews_book
  ON commercial_reviews(book_id, created_at);

CREATE TABLE IF NOT EXISTS submission_records (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  platform TEXT NOT NULL DEFAULT '',
  submitted_at TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending',
  editor_score REAL,
  reject_reason TEXT,
  signed_at TEXT,
  contract_status TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_submission_records_book
  ON submission_records(book_id, created_at);

CREATE TABLE IF NOT EXISTS profile_change_logs (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  action TEXT NOT NULL DEFAULT 'update',
  before_json TEXT,
  after_json TEXT,
  actor TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_profile_change_logs_book
  ON profile_change_logs(book_id, created_at);
`);

// 轻量迁移：保留结构不合格的设定卡半成品，供人工补齐人物后走 PATCH /books/:id/canon
try {
  db.exec('ALTER TABLE books ADD COLUMN canon_draft_json TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：文风预设（NULL 视为 default，存量书行为不变）
try {
  db.exec('ALTER TABLE books ADD COLUMN style_preset TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：提示词段追溯（S7）——记录生成该章时各可覆盖段的激活版本与整体指纹
try {
  db.exec('ALTER TABLE chapters ADD COLUMN prompt_hash TEXT');
} catch {
  /* 列已存在 */
}
try {
  db.exec('ALTER TABLE chapters ADD COLUMN prompt_versions_json TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：书级策略（记忆窗口 / 群像配比）；NULL 表示全部取默认值，行为与改造前一致
try {
  db.exec('ALTER TABLE books ADD COLUMN policies_json TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：故事进度画布的位置与手动连线
try {
  db.exec('ALTER TABLE books ADD COLUMN story_graph_json TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：本章注入了哪些记忆（卷概要几卷 / 近几章摘要 / 各段字数）。
// 既让作者能看到"这章参考了什么"，也是提示词 A/B 评测的可比变量。
try {
  db.exec('ALTER TABLE chapters ADD COLUMN memory_json TEXT');
} catch {
  /* 列已存在 */
}

// 轻量迁移：账号状态（active | disabled）与会话纪元。停用立即失效；
// 登出 / 重置密码 / 停用时自增 epoch，已签发的旧 Cookie 随即作废。
try {
  db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
} catch {
  /* 列已存在 */
}

try {
  db.exec('ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0');
} catch {
  /* 列已存在 */
}

// 轻量迁移：内部账号标志（绕过方案/额度限制）
try {
  db.exec('ALTER TABLE users ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0');
} catch {
  /* 列已存在 */
}

// 轻量迁移：账号域（customer / super）。超级账号仍保留 users 行以持有书籍与任务，
// 但后台用户管理只通过 customer_users 视图读取，永远看不到它。
try {
  db.exec("ALTER TABLE users ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'customer'");
} catch {
  /* 列已存在 */
}

// 手机号唯一：历史账号 phone 为 NULL，不参与唯一约束
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL');

// 每个提示词段同一时刻只能有一个激活版本（回滚 = 事务内切换 is_active）
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_prompt_segments_active ON prompt_segments(key) WHERE is_active = 1');

// 建书幂等：client_token 由前端草稿生成，历史书为 NULL 不参与约束
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_client_token
  ON books(user_id, client_token) WHERE client_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_books_drafts
  ON books(status, created_at) WHERE status = 'planning';
`);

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

-- 后台审计检索：按操作者/动作过滤，均按时间倒序
CREATE INDEX IF NOT EXISTS idx_admin_audit_admin
  ON admin_audit_logs(admin_id, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_audit_action
  ON admin_audit_logs(action, created_at);

-- 退款筛选：列表按退款状态 + 时间
CREATE INDEX IF NOT EXISTS idx_orders_refund
  ON orders(refund_status, created_at);

-- 审核日志上下文检索：从章节/任务反查审核记录
CREATE INDEX IF NOT EXISTS idx_moderation_logs_chapter
  ON moderation_logs(chapter_id, created_at);
CREATE INDEX IF NOT EXISTS idx_moderation_logs_job
  ON moderation_logs(job_id, created_at);

-- 反馈/线索处理状态筛选（迁移补列之后才能建）
CREATE INDEX IF NOT EXISTS idx_feedback_status
  ON feedback(status, created_at);
CREATE INDEX IF NOT EXISTS idx_leads_status
  ON leads(status, created_at);
`);

// 后台用户管理的只读边界：超级账号（account_kind='super'）不进入客户视图。
// 显式列而不是 SELECT *，避免未来加列时视图静默漂移。
db.exec(`
CREATE VIEW IF NOT EXISTS customer_users AS
SELECT id, email, name, plan, status, phone, trial_ends_at,
       plan_expires_at, unlimited, created_at
  FROM users
 WHERE account_kind = 'customer';
`);

// 轻量迁移：prompt_eval_runs v2 —— book_id 可空 + case_id/dataset_id。
// SQLite 不能 ALTER COLUMN 去 NOT NULL，旧库只能重建表（表很小、可丢性低，仍保留全部旧行）。
{
  const evalColumns = db.prepare('PRAGMA table_info(prompt_eval_runs)').all() as Array<{ name: string }>;
  if (!evalColumns.some((column) => column.name === 'case_id')) {
    try {
      db.exec(`
        BEGIN;
        ALTER TABLE prompt_eval_runs RENAME TO prompt_eval_runs_legacy;
        CREATE TABLE prompt_eval_runs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          book_id TEXT,
          segment_key TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT 'canon',
          case_id TEXT,
          dataset_id TEXT,
          baseline_json TEXT NOT NULL,
          candidate_json TEXT NOT NULL,
          variables_json TEXT NOT NULL,
          metrics_json TEXT NOT NULL,
          samples_json TEXT,
          samples_kept INTEGER NOT NULL DEFAULT 0,
          actor TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        INSERT INTO prompt_eval_runs
          (id, user_id, book_id, segment_key, target, baseline_json, candidate_json, variables_json,
           metrics_json, samples_json, samples_kept, actor, created_at)
        SELECT id, user_id, book_id, segment_key, target, baseline_json, candidate_json, variables_json,
               metrics_json, samples_json, samples_kept, actor, created_at
          FROM prompt_eval_runs_legacy;
        DROP TABLE prompt_eval_runs_legacy;
        COMMIT;
      `);
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 事务已结束时忽略 */
      }
    }
  }
}

/**
 * 更新查询计划统计。启动时执行一次，之后由 db-maintenance 每天执行：
 * 长期写入后统计信息会失真，导致索引选择退化。
 */
export function optimizeDatabase(): void {
  try {
    db.exec('PRAGMA optimize');
  } catch {
    /* 老版本 SQLite 不支持时忽略 */
  }
}

optimizeDatabase();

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

/** 单写事务：SQLite 单连接下用 BEGIN IMMEDIATE 串行化，失败自动回滚。 */
export function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已结束时忽略 */
    }
    throw error;
  }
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
