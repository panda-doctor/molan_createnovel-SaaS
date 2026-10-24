# 后端接口与数据/记忆存储评估

> 进度更新：2026-10-24（第五轮）。生产化六项收口：内容审核与 AI 标识、SMTP 与 outbox、Sentry 与脱敏、DOCX 导出、微信 Native 支付（对账 + 到期降级）、Postgres 暂缓期监控与 runbook。测试 157 例 / 20 文件全绿，typecheck 0 error。

结论先行：**核心创作闭环、边界能力、记忆一致性与商业化闭环均已补齐（49 个端点）**。后端剩余缺口主要是「摘要人工编辑」与长程记忆；用户端仍有 3 个 P0、13 个 P1 的体验缺口，见第九章。支付已接入微信 Native，未配置商户参数时仍可后台改 `users.plan` 手动开通。

### 0.2 本轮变更（2026-10-24，生产化六项）

| 项 | 内容 |
|---|---|
| 内容安全 | `moderation.ts` 统一入口 + 阿里云适配器 + 关键词兜底；输入/输出四类场景过审；超时降级不阻塞创作；`moderation_logs` 只存哈希与分类 |
| AI 标识 | `ai-label.ts`（aigc-v1）；TXT/DOCX 显式声明 + 机器可读块 + 响应头；`chapters.ai_generated/ai_label_version/ai_model` 留痕 |
| 邮件 | `mailer.ts` 支持 `console/smtp/memory`；`mail_outbox` + 15 秒 worker + 1/5/30 分钟退避；四类模板（验证/重置/任务完成/支付收据） |
| 可观测 | Sentry 前后端 + `withMonitor` Cron；`beforeSend` 剥离请求体/Cookie/长文本；健康检查含审核、Sentry、邮件通道与积压 |
| 导出 | 统一 `export/book-export.ts`；`format=txt / docx`；DOCX 含封面、目录域、标题层级、页脚页码与核心属性；并发与字符上限保护 |
| 支付 | 服务端价目表、微信 API v3 Native 下单/查单、回调原始体验签 + AES-256-GCM 解密、条件更新幂等履约、15 分钟关单、到期 3 天宽限降级；`billing:reconcile` 与 `db:metrics` 巡检 |
| Postgres | 暂缓期：WAL + `busy_timeout=5000` + `synchronous=NORMAL` + 每日 `PRAGMA optimize`；单写约束；恢复阈值与 runbook 见 `docs/postgres-migration.md` |

> 仍需人工完成的外部依赖（微信商户资质、SMTP 域名验证、Sentry 项目、法务终审、首笔真实支付、支付恢复演练）已整理为第八章的 H1–H6，可按顺序逐项执行。
> 用户端待完善清单（3 个 P0、13 个 P1、21 个 P2）已整理为第九章，可按批次拆任务。

### 0.1 本轮变更（2026-10-24，新建书可靠性）

| 项 | 内容 |
|---|---|
| canon 异步 | `POST /books/:id/plan` 默认返回 202 `{jobId, reused}`，只入队不阻塞；`?sync=1` 或 `CANON_ASYNC=0` 保留旧同步 200 作为回滚开关 |
| 任务恢复 | 新增 `jobs.error_code`（llm_auth / llm_rate_limit / llm_timeout / llm_upstream / llm_empty / canon_invalid / book_missing / interrupted）；`GET /books/:id` 返回 `canonJob`；SSE 断线后 `useJobStream` 每 3 秒轮询兜底 |
| 失败处置 | 失败卡展示可操作原因，提供「重试生成 / 返回修改 / 删除这本书」；删除立即释放方案额度，不自动删除书 |
| 草稿治理 | `draft-cleanup.ts` 只清理超过 24 小时、无 canon、无排队/运行中任务的 planning 书（条件删除防并发误删）；`DRAFT_CLEANUP_DRY_RUN=1` 只统计；书架展示「设定未完成」+ 继续/删除入口 |
| 建书幂等 | `books.client_token` + 部分唯一索引 `(user_id, client_token)`；同 token 重复/并发提交返回同一本书且不消耗额度 |
| 回退编辑 | canon 前允许改书名/题材/平台/主题/核心设定/章数/每卷章数/每章字数；canon 后仅书名；canon 任务运行中返回 409 `canon_running` |
| 篇幅与卷数 | 预设 20/5/2000、600/20/2200、1000/25/2300；有效每卷章数 = `min(提交值, 方案上限)`（试用 3），Step 2/3 的卷数、章节范围与文案全部按有效值展示；`ensureVolume` token 预算 2200 → 4000，缺失章节用确定性兜底补齐 |
| 前端体验 | 本地草稿 500ms 防抖保存、24 小时 TTL、刷新恢复；未绑定 Key 显示演示模式横幅；输入边界与服务端 zod 对齐并做失焦钳制与行内提示 |
| 测试 | 新增 `canon-job.integration.test.ts`（10 例）、`draft-cleanup.test.ts`（7 例）、`canon.test.ts`（12 例）、`newBookValidation/newBookDraft`（11 例）；全量 129 例 / 14 文件通过，typecheck 0 error，web build 成功 |

**验收与回滚**：异步任务成功后才写 `canon_json/volumes_json` 并置 `status='ready'`，失败书保持 planning；`recoverStaleJobs` 同时收敛 queued/running 并写 `interrupted`。异常时设置 `CANON_ASYNC=0` 回退同步生成；人工清理可先用 `DRAFT_CLEANUP_DRY_RUN=1` 观察数量。

---

## 一、结论摘要

| 维度 | 状态 | 判断依据 |
|---|---|---|
| 接口完整性 | ✅ | 49 个端点覆盖注册（手机号唯一）→设定卡（可编辑）→建卷（蓝图可编辑）→逐章/整卷生成→审稿→改稿（防并发/记忆刷新）→重生成/删除→版本→导出→订阅支付 |
| 数据存储 | ✅ | SQLite 单文件 + 18 张表（新增 `orders`/`billing_events`/`mail_outbox`/`moderation_logs` 等）+ 外键级联 + 唯一约束；备份/校验脚本就绪 |
| 记忆存储 | ✅ 主链路 / ⚠️ 不可编辑 | 改稿/回滚置 `summary_stale` 并异步重算，生成前对近 3 章做 stale 补偿；摘要可查看、可重算，但不能手改 |
| 三者联动 | ✅ | 记忆写入覆盖生成、重生成、人工改稿、回滚四条路径；stale 标记作为最终一致性兜底 |
| 定价与配额 | ✅ | 14 天试用、免费每天 1 章、导出前每章可重生成 1 次、创作者每书每天 6 章；配额按东八区自然日预留/释放 |
| 前端可用性 | ✅ 主链路 / ⚠️ 局部 | 定价文案、注册手机号、设置试用状态、书架/详情页配额提示均已接；删除/单章重生成仍缺页面按钮 |
| 测试保障 | ✅ | 157 例测试（20 文件）全通过、typecheck 0 error；smoke 14/14（上次记录，未复跑） |

---

## 二、后端接口清单与完成状态

### 2.1 端点总览（49 个）

| 模块 | 端点数 | 端点 | 状态 |
|---|---|---|---|
| 认证 `auth` | 7 | `POST /register`、`/login`、`/logout`、`/verify-email`、`/forgot-password`、`/reset-password`、`GET /me` | ✅ |
| 账号 `me` | 5 | `GET /notifications`、`POST /notifications/read`、`POST /verification-email`、`GET /export`、`DELETE /` | ✅ |
| 凭据 `credentials` | 3 | `PUT /`、`DELETE /`、`POST /test` | ✅ |
| 书籍 `books` | 12 | `GET /`、`POST /`、`GET /:id`、`PATCH /:id`、`DELETE /:id`、`POST /:id/plan`、`POST /:id/generate`、**`POST /:id/generate-next`**、`GET /:id/metrics`、`GET /:id/export`、**`PATCH /:id/canon`**、**`PATCH /:id/volumes/:volumeIndex`** | ✅ |
| 章节 `chapters` | 11 | `GET /:id`、`PATCH /:id`、`GET /:id/versions`、`GET /:id/versions/:no`、`POST /:id/rollback`、`POST /:id/rewrite`、`POST /:id/approve`、`POST /:id/feedback`、**`DELETE /:id`**、**`POST /:id/regenerate`**、**`POST /:id/summary`** | ✅ |
| 任务 `jobs` | 3 | `GET /`、`GET /:id`、`GET /:id/events`（SSE） | ✅ |
| 留资 `leads` | 1 | `POST /` | ✅ |
| 支付 `billing` | 6 | `GET /plans`、`POST /orders`、`GET /orders`、`GET /orders/:id`、`POST /wechat/notify`、`POST /orders/:id/mock-pay`（仅本地） | ✅ |
| 健康 `health` | 1 | `GET /api/health` | ✅ |

### 2.2 边界接口补齐情况（2026-10-23）

| 能力 | 端点 | 后端 | 前端 | 说明 |
|---|---|---|---|---|
| 删除章节 | `DELETE /chapters/:id` | ✅ | ⚠️ 仅 `api.deleteChapter`，页面无按钮 | 级联删版本链，显式清 `feedback`；删除后重跑整卷只补该章 |
| 单章重新生成 | `POST /chapters/:id/regenerate` | ✅ | ⚠️ 仅 `api.regenerateChapter`，页面无按钮 | 异步任务 + SSE；覆盖正文并追加版本，历史版本可回滚 |
| 设定卡编辑 | `PATCH /books/:id/canon` | ✅ | ✅ 书籍详情页「编辑设定卡」 | JSON 编辑；校验 worldview/main_line/主角 ≥2/铁律 ≥3，不合法返回 422 `canon_invalid` |
| 卷蓝图编辑 | `PATCH /books/:id/volumes/:volumeIndex` | ✅ | ✅ 书籍详情页「编辑蓝图」 | 可改卷标题/主题/卷末钩子/`chapterPlan`；章号越界 400，卷未生成 404 |

### 2.3 接口级缺陷修复记录（2026-10-23）

| 缺陷 | 修复方式 | 验证 |
|---|---|---|
| 记忆不随改稿刷新 | `PATCH /chapters/:id` 将 `summary_stale` 置 1，`setImmediate` 异步重算摘要；`POST /chapters/:id/summary` 提供手动重试；生成前 `refreshStaleWindow()` 对近 3 章 stale 摘要做同步补偿 | 集成测试「改稿后的记忆刷新」2 例 |
| 回滚不刷新记忆 | `POST /:id/rollback` 同样置 stale 并调度重算，响应返回 `updatedAt` / `summaryStale` | 同上（共用手动刷新用例） |
| 失败原因无明细 | `jobs.failures` 存 `[{chapterIndex, message, at}]`（保留最近 20 条），整卷逐章失败即追加；`GET /jobs/:id` 与 SSE 快照返回 `failures` | 集成测试「任务失败明细」 |
| 并发编辑无乐观锁 | `PATCH /chapters/:id` 接受 `updatedAt` 基线，条件更新 0 行返回 409 `conflict`（附 `currentUpdatedAt`）；不带基线视为强制覆盖 | 集成测试「章节保存乐观锁」 |

**仍存在的边界**：

| 缺口 | 说明 |
|---|---|
| 摘要不可手改 | 只能查看与重算；作者校对后无法直接修正措辞 |
| 长程记忆缺失 | 仍只有近 3 章滑动窗口，无卷级摘要与角色状态表 |

---

## 三、数据存储的具体类型与结构

### 3.1 存储类型

| 项 | 实现 |
|---|---|
| 数据库 | **SQLite**（Node 内置 `node:sqlite` 的 `DatabaseSync`，同步 API），单文件 |
| 文件位置 | `config.dbPath`，默认 `<repo>/.data/novel.db`；生产容器内 `/app/.data/novel.db`，宿主机 `deploy/data` 卷挂载 |
| 连接级 PRAGMA | `journal_mode = WAL`（读写并发）、`foreign_keys = ON`、`busy_timeout = 5000`、`synchronous = NORMAL`、`wal_autocheckpoint = 1000`；启动与每日执行 `PRAGMA optimize` |
| 主键 | 应用层 `randomUUID()` 生成 TEXT |
| 时间 | ISO-8601 字符串（TEXT），UTC 存储 |
| 结构化字段 | JSON 序列化后存 TEXT（无 JSONB、无数组类型） |
| 访问层 | `db.ts` 的 `one/many/exec`（同步）+ `data/` 下的 `DataStore` 异步适配（当前仅 auth/leads 走适配层） |
| 迁移方式 | 启动时 `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... ADD COLUMN` 包裹 try/catch 的轻量迁移；**无 migration 文件、无版本表** |
| 备份 | `VACUUM INTO` 在线快照 + `db:verify` 完整性校验 |

### 3.2 表结构（核心 13 张）

| 表 | 作用 | 关键字段 | 约束/关联 |
|---|---|---|---|
| `users` | 账号 | id, email, name, password_hash, plan, email_verified_at, created_at | email UNIQUE |
| `api_keys` | 用户 DeepSeek Key 密文 | user_id(PK), cipher, last4, status, updated_at | → users CASCADE |
| `books` | 书籍与全局设定 | id, user_id, title, genre, platform, topic, core_setting, status, total_chapters, volume_size, words_per_chapter, **canon_json**, **volumes_json** | → users CASCADE |
| `volumes` | 分卷蓝图 | id, book_id, volume_index, title, theme, cliffhanger, **chapter_plan(JSON)**, status | UNIQUE(book_id, volume_index) |
| `chapters` | 章节正文与记忆 | id, book_id, volume_index, chapter_index, title, content, word_count, **summary**, status, qc_json, review_json, metrics_json, rounds, human_edited | UNIQUE(book_id, chapter_index) |
| `chapter_versions` | 版本链 | id, chapter_id, version_no, source(ai/ai_demo/human/rollback), content, word_count, note | UNIQUE(chapter_id, version_no) |
| `jobs` | 生成任务 | id, user_id, book_id, type, volume_index, status, total/completed/failed, stage, message, error | 部分唯一索引：`(book_id, volume_index, type) WHERE status IN ('queued','running')` |
| `notifications` | 站内通知 | id, user_id, kind, title, body, read | → users CASCADE |
| `llm_calls` | 模型调用台账 | id, user_id, job_id, chapter_index, model, prompt_chars, completion_chars, latency_ms, ok | 无外键（应用层清理） |
| `events` | 行为埋点 | id, user_id, name, props(JSON) | 无外键 |
| `feedback` | 章节评价 | id, user_id, chapter_id, verdict, reason | 无外键 |
| `leads` | 落地页留资 | id, email, company, name, source | email UNIQUE |
| `auth_tokens` | 一次性令牌 | id, user_id, kind, token_hash(sha256), expires_at, used_at | → users CASCADE，token_hash UNIQUE |

> 生产化新增的 5 张表：`generation_logs`（额度台账）、`orders`（支付订单）、`billing_events`（履约审计）、`mail_outbox`（发件箱）、`moderation_logs`（审核留痕，只存哈希）。字段与索引以 `apps/api/src/db.ts` 为准。

### 3.3 存储设计的三个特征

1. **JSON 列承担半结构化数据**：`canon_json`（世界观/角色/铁律）、`chapter_plan`（章号→任务）、`qc/review/metrics_json`、`events.props`。查询不依赖 JSON 内部字段，只整块读写。
2. **幂等靠唯一约束而非事务锁**：`UNIQUE(book_id, chapter_index)` + `ON CONFLICT DO NOTHING`，重复触发同一卷不会产生重复章节。
3. **事务按需使用**：章节与 v1 版本仍是两条独立 `exec`，进程在中间崩溃会留下"有章节无版本"的状态（下次生成会补写 v1）；支付履约与到期更新已用 `db.ts#transaction()`（`BEGIN IMMEDIATE`）保证原子性。

---

## 四、小说记忆存储：机制与关键流程

### 4.1 三层记忆模型

| 层 | 存储位置 | 内容 | 生命周期 | 注入方式 |
|---|---|---|---|---|
| **L1 全局设定（硬约束）** | `books.canon_json` | 世界观、力量体系、主角团/反派档案、主线目标与阶段、铁律、行为准则、金手指账本、基调 | 建书后生成一次，**可经 `PATCH /books/:id/canon` 编辑**（不回溯改写已生成章节） | `canonSlim()` 压缩后整块注入；`castFor()` 选 2–3 名角色档案；`redlineFor()` 拼红线；`ledgerFor()` 拼账本 |
| **L2 卷级蓝图（中程计划）** | `volumes.chapter_plan`（JSON） | `{ "12": "本章任务", ... }` 逐章分工、卷主题、卷末悬念 | 首次生成该卷时由 `ensureVolume` 产出并写回，**可经 `PATCH /books/:id/volumes/:no` 编辑** | 取当前章任务拼进 `【本章细纲】` |
| **L3 章级摘要（近程记忆）** | `chapters.summary` | 150–250 字客观摘要：关键事件、人物状态变化、伏笔 | 每章生成结束时写入 | 取 `chapter_index < 当前` 的**最近 3 章**，拼成 `ch1：…\nch2：…` 注入 |

### 4.2 生成一章的完整时序

```
generateChapter()
 ├─ 读 canon_json                          （L1）
 ├─ 读 volumes.chapter_plan                （L2）
 ├─ SELECT summary ... LIMIT 3             （L3，倒序取 3 再 reverse）
 ├─ buildChapterPrompt()  ← 设定 + 角色 + 前文记忆 + 细纲 + 任务 + 红线 + 字数
 ├─ callLlm 生成正文（无 Key 走 mock）
 ├─ runQc() 硬门（字数/AI 套话/禁意象/引号外"我"）
 ├─ 循环 ≤3 次：buildReviewPrompt → parseReview → decide()
 │    └─ 不过则 buildRewritePrompt 重写（最多 2 轮）
 ├─ buildSummaryPrompt(最终正文) → parseSummary → title + summary
 └─ 落库 chapters（ON CONFLICT DO NOTHING）+ 首次写 chapter_versions v1
```

关键代码位置：

```234:256:novel-saas/apps/api/src/generation.ts
  const prev = many<{ summary: string; chapter_index: number }>(
    'SELECT summary, chapter_index FROM chapters WHERE book_id = ? AND chapter_index < ? ORDER BY chapter_index DESC LIMIT 3',
    book.id, chapterIndex,
  ).reverse();
  const prevSummaries = prev.length ? prev.map((row) => `ch${row.chapter_index}：${row.summary}`).join('\n') : '无';
```

```304:322:novel-saas/apps/api/src/generation.ts
  const summaryResult = await callLlm({ ... prompt: buildSummaryPrompt(text) ... });
  const parsedSummary = parseSummary(summaryResult.content, `第${chapterIndex}章`);
  ... INSERT INTO chapters (... summary, ...) ON CONFLICT (book_id, chapter_index) DO NOTHING
```

### 4.3 记忆链路的断点与现状

| 断点 | 现状 |
|---|---|
| **① 改稿不刷新摘要** | ✅ 已修复：保存/回滚置 `summary_stale=1` → 异步重算 → 生成前对近 3 章做 stale 补偿；人工可在工作台「记忆」标签重算 |
| ② 只有 3 章滑动窗口 | ⚠️ 未变：`LIMIT 3`，无卷级摘要、无角色状态表、无伏笔台账 |
| ③ 记忆不可见 | ⚠️ 部分修复：工作台可查看摘要与 stale 状态、可重算，但不能编辑 |
| ④ 记忆与正文可能冲突 | ⚠️ 未变：摘要仍由模型生成，无一致性校验；stale 机制只保证"新"，不保证"对" |

> 2026-10-23 补充：L1/L2 现已可编辑，但改动只作用于后续生成 —— 已生成章节的正文不会重写，`chapter_plan` 的修改也不会回填到已存在章节。断点 ① 已修复，记忆链路的剩余工作集中在"可编辑"与"长程化"。

---

## 五、三者关联关系与完成状态

### 5.1 调用链路

```
前端
  │  REST/SSE
  ▼
路由层（49 端点）
  │  ├─ 鉴权：requireAuth → 查 users
  │  ├─ 写操作：exec/one/many（同步 SQLite）
  │  └─ 生成：enqueueVolume / enqueueChapter → jobs 表 → setImmediate 队列
  ▼
generation.ts（记忆的唯一写入方之一）
  ├─ 读记忆：canon_json + chapter_plan + 近 3 章 summary
  ├─ 调模型：llm.ts → llm_calls 台账
  ├─ 质检：packages/engine（纯函数）
  └─ 写记忆：chapters.summary + chapters + chapter_versions
  ▼
SQLite（WAL，18 表）
  └─ 备份：VACUUM INTO → db:verify
```

### 5.2 状态矩阵

| 能力 | 接口 | 存储 | 记忆 | 综合 |
|---|---|---|---|---|
| 注册/登录/找回密码 | ✅ | ✅ | — | ✅ 完成 |
| 建书 + 生成设定卡 | ✅ | ✅ canon_json | ✅ L1 写入 | ✅ 完成 |
| 建卷/生成整卷 | ✅ | ✅ volumes/jobs | ✅ L2 写入 | ✅ 完成 |
| 单章生成 + QC + 重写 | ✅ | ✅ chapters/versions | ✅ L3 读 + 写 | ✅ 完成 |
| 人工改稿 | ✅ | ✅ 版本链 + 乐观锁 | ✅ 自动重算摘要（stale → 后台刷新） | ✅ 完成 |
| 回滚 | ✅ | ✅ 版本链 | ✅ 自动重算摘要 | ✅ 完成 |
| 单章重生成 | ✅ | ✅ 覆盖正文 + 追加版本 | ✅ 生成时重算 summary 并清 stale | ✅ 完成（UI 按钮待接） |
| 删除章节 | ✅ | ✅ 级联删版本链 | ✅ 删后重跑只补该章 | ✅ 完成（UI 按钮待接） |
| 修改设定卡 | ✅ | ✅ canon_json | ✅ L1 可改，仅影响后续章节 | ✅ 完成 |
| 修改卷蓝图 | ✅ | ✅ volumes.chapter_plan | ✅ L2 可改，仅影响后续章节 | ✅ 完成 |
| 查看/重算记忆 | ✅（查看/重算） | ✅ 已存 | ✅ stale 可见，可手动重算 | ⚠️ 不可手改 |
| 并发保存 | ✅ 409 冲突 | ✅ 条件更新 | — | ✅ 完成 |
| 任务失败排障 | ✅ `failures` 明细 | ✅ jobs.failures | — | ✅ 完成（详情页已展示） |
| 导出 | ✅ TXT / DOCX | ✅ | — | ✅ 完成（含 AI 标识与响应头） |

### 5.3 完成度判定

| 层面 | 判定 |
|---|---|
| **接口层** | 49 端点，核心闭环、边界能力、2.3 的 4 项缺陷、定价配额与订阅支付全部落地；剩余缺口只有摘要人工编辑与长程记忆，约占设计面 3% |
| **前端层** | 主链路可用；设定卡/卷蓝图编辑、记忆状态与手动重算、冲突处置、失败明细、试用/配额提示均已接页面；删除章节与单章重生成仅有 API 封装 |
| **存储层** | 满足当前单机规模；缺 migration 版本管理；资金/履约已有 `transaction()`，其余写入按单条语句执行；并发写已有应用层乐观锁 |
| **记忆层** | 写链路覆盖生成、单章重生成、人工改稿、回滚；stale 标记 + 生成前补偿保证"记忆不落后于正文"；仍缺人工修正与长程记忆 |

---

## 六、建议补齐顺序

### 6.1 已完成（2026-10-23）

| 事项 | 交付物 |
|---|---|
| `DELETE /chapters/:id` | 级联删版本链、显式清 `feedback`；测试覆盖「删除后重跑整卷只补该章」 |
| `POST /chapters/:id/regenerate` | 异步任务 + SSE；覆盖正文、追加版本、重算 `summary` 并清 stale |
| `PATCH /books/:id/canon` | 结构校验（worldview/主线/主角 ≥2/铁律 ≥3，不合法 422）+ 书籍详情页 JSON 编辑器 |
| `PATCH /books/:id/volumes/:volumeIndex` | 章号范围校验（越界 400）、未生成卷 404 + 卷蓝图编辑器 |
| 摘要随改稿刷新 | `summary_stale` 标记 + `setImmediate` 异步重算 + 生成前 `refreshStaleWindow()` 补偿 + `POST /chapters/:id/summary` 手动重试 |
| 任务失败明细 | `jobs.failures` 落库（章节号/原因/时间，保留 20 条），`GET /jobs/:id` 与 SSE 均返回；详情页展示 |
| 章节保存乐观锁 | `PATCH /chapters/:id` 支持 `updatedAt` 基线，冲突返回 409；工作台提供「载入最新版本 / 保留我的版本」 |
| 工作台记忆面板 | 「记忆」标签展示摘要与 stale 状态，支持手动刷新；保存后自动轮询回填 |

验证记录（截至 2026-10-23 第三轮）：`npm test` 83 例 / 9 文件全通过；`npm run typecheck`（engine → api → web）0 error。

### 6.2 待补齐

| 优先级 | 事项 | 理由 |
|---|---|---|
| **P1** | `PATCH /chapters/:id/summary`（摘要人工编辑）+ `GET /books/:id/memory`（全书记忆视图） | 校对后可直接修正措辞，而不只是重算 |
| **P1** | 章节页接「删除章节」「单章重新生成」按钮（API 客户端已就绪） | 补齐前端边界能力 |
| **P2** | 卷级摘要表 + 角色状态表（长程记忆） | 支撑 20 卷以上的书 |
| **P2** | 生成队列外置（BullMQ + Redis）、限流外置 | 多实例部署的前提 |

---

## 七、定价与配额落地（2026-10-23）

### 7.1 方案口径

| 方案 | 价格 | 书数 | 新章额度 | AI 重生成 | 试用 |
|---|---|---|---|---|---|
| 试用 | ¥0 | 1 本 | 每天 1 章（东八区自然日） | 每章 1 次，导出 TXT 后关闭 | 注册起 14 天 |
| 创作者 | ¥39/月（不变） | 3 本 | 每本每天 6 章（合计 18） | 不限 | 无 |
| 工作室 | 面议（不变） | 99 本 | 不限 | 不限 | 无 |

- 试用到期：禁止新建书籍、生成/重生成章节、canon 与局部重写；保留阅读、手动改稿、版本回滚、审稿报告、TXT 导出。
- 手机号：新注册必填，11 位格式 + 数据库唯一；仅唯一校验，不做短信验证；登录仍用邮箱，历史账号 `phone` 可为 NULL。
- 额度按「入队预留 → 成功确认 / 失败释放」记账，避免并发点击绕过；整卷生成按当日剩余额度截断。

### 7.2 实现落点

| 层 | 改动 |
|---|---|
| 数据 | `users.phone`、`users.trial_ends_at`；`books.exported_at`；新表 `generation_logs(id,user_id,book_id,chapter_index,kind,day,job_id,status,created_at)` + 3 个索引；老 trial 账号回填注册时间 + 14 天 |
| 后端 | 新增 `plans.ts`（限额/试用状态）、`quotas.ts`（额度预留与释放）；注册手机号唯一；`POST /books/:id/generate-next`；整卷生成截断；重生成规则；导出留痕；`GET /books/:id` 返回 `quota`；`/auth/me` 返回手机号与试用状态 |
| 前端 | 定价页免费/创作者文案与页脚；注册页手机号；设置页手机号与试用剩余；书架建书上限；书籍详情页按方案切换「生成下一章 / 生成本卷 / 试用已结束」并显示当日额度；工作台到期后隐藏 AI 重写 |
| 测试 | 新增 `plan-limits.integration.test.ts` 14 例；改造主链路与章节运维测试账号为 creator；全量 83 例 / 9 文件通过 |

### 7.3 未做 / 后续

| 事项 | 说明 |
|---|---|
| 支付与自动升档 | 已接入微信 Native：服务端价目表、回调验签、幂等履约、主动查单与到期降级；未配置商户参数时保留后台修改 `users.plan` 的手动开通兜底。执行细则见第八章 |
| 手机号归属验证 | 按确认口径只做格式 + 唯一；如需真正防批量注册，需接入短信验证码服务 |
| 工作室配额 | 保持不限，未按席位做细分限额 |

---

## 八、人工任务执行方案

> 本章只覆盖**必须由人完成**的六项外部依赖，与 `docs/manual-tasks.md` 的 M16–M18 保持同一口径。
> `H1–H6` 是执行编号，`M` 编号是原始任务编号：操作命令以对应 M 条目与专题文档为准，本章补齐负责角色、前置依赖、材料凭据、执行顺序、完成判定、失败回退、归档方式与上线影响。
> 时间以 `T` 日（启动日）相对表示，`T+0` 即开工当天；外部资质按工作日计，其余按自然日计。
> 六项全部完成前，平台可以继续内测与创作，但**不得开放真实收款与公开上线**。

### 8.1 总览矩阵与执行顺序

**角色代码**（同一人可身兼多角色，文档只记角色不记人名）：

| 角色 | 职责范围 |
| --- | --- |
| `PO` 项目/运营负责人 | 对外申请、合同与资质材料、进度台账、验收签字、发布决策 |
| `BE` 后端开发 | 环境变量与证书配置、接口联调、日志与数据核对、缺陷修复 |
| `OPS` 运维 | 域名/HTTPS/防火墙、DNS 记录、Sentry 与告警、备份与演练环境 |
| `LEGAL` 法务 | 协议与 AI 标识文案终审、申诉流程确认、合规口径签字 |
| `FIN` 财务 | 对公账户、结算账户、退款与对账确认 |

**六项总览**：

| 编号 | 事项 | 负责角色 | 前置依赖 | 预计耗时 | 阻塞等级 | 对应 manual-tasks |
| --- | --- | --- | --- | --- | --- | --- |
| H1 | 微信商户资质与证书办理 | `PO` 主责，`BE`/`OPS`/`FIN` 配合 | 营业执照、法人身份、对公账户、已备案域名与 HTTPS | 3–10 个工作日（资质）+ 0.5 天配置 | **P0** 阻塞真实收款 | M18 前半 |
| H2 | SMTP 域名验证 | `OPS` 主责，`BE` 配合 | 可管理 DNS 的域名、发信服务商账号 | 1–3 天（DNS 生效） | P1 阻塞找回密码与支付收据 | M17 |
| H3 | Sentry 项目创建 | `OPS` 主责，`BE` 配合 | Sentry 账号（SaaS 或境内自建）、前后端 release 规范 | 0.5–1 天 | P1 阻塞支付上线 | M12，关联 M19 |
| H4 | 法务终审 AI 标识文案 | `LEGAL` 主责，`PO`/`BE` 配合 | 现有协议页面、`docs/compliance.md`、导出样例 | 2–5 天（含一轮修改） | **P0** 合规门槛 | M14、M16 |
| H5 | 首次真实小额支付联调 | `BE` 主责，`PO`/`FIN` 配合 | H1、H2、H3 全部完成；测试账号与小额预算 | 0.5 天 | **P0** 阻塞开放购买 | M18 后半 |
| H6 | 支付恢复演练 | `BE` 主责，`OPS`/`FIN` 见证 | H5 通过；Sentry 告警可用；对账脚本可执行 | 0.5–1 天 | P1 未通过则支付保持灰度 | M18 收尾，关联 M11 |

**建议执行顺序**：

```text
T+0      H1 提交入驻与类目申请 ─┐
         H4 送法务终审 ─────────┤（两项外部等待最长，第一天必须启动）
         H2 申请发信服务 ───────┤
         H3 创建 Sentry 项目 ───┘
T+1～T+3 H2 配 SPF/DKIM/DMARC；H3 配 Cron 与告警；H4 第一轮意见
T+3～T+7 H1 资质/类目审核 → 配证书与回调 → H4 定稿 → 部署新版本
T+7～T+10 H5 首笔真实小额支付（必须等 H1/H2/H3 全部就绪）
T+10～T+12 H6 支付恢复演练 → 归档 → 开放购买
```

**相对时间表与里程碑**：

| 阶段 | 时间 | 并行事项 | 里程碑/产出 |
| --- | --- | --- | --- |
| A 启动 | `T+0` | H1 提交、H2 申请、H3 建项目、H4 送审 | 四份申请/工单号可查 |
| B 配置 | `T+1～T+3` | H2 DNS 生效、H3 告警就绪、H4 首轮意见 | 邮件可送达、Sentry 可见事件 |
| C 等待与定稿 | `T+3～T+7` | H1 审核中、H4 改稿定稿 | 法务书面确认、商户号下发 |
| D 支付联调 | `T+7～T+10` | H1 证书配置、H5 首笔支付 | 沙箱/真实小额支付跑通、对账 0 差异 |
| E 演练与上线 | `T+10～T+12` | H6 六场景演练、归档 | 演练报告签字、开放购买入口 |

**关键路径与边界**：

- H1 的 3–10 个工作日是唯一硬等待；H4 的法务意见可能触发一次文案版本发布（预留 2–5 天）。两者必须在 `T+0` 启动。
- H2、H3 与 H1 完全并行；H2 的 DNS 生效通常 24–72 小时，建议第一天就提交记录。
- H5 必须串行在 H1 之后，且要求 H2（收据邮件）、H3（回调失败告警）已就绪；缺一项则只做 sandbox/mock 验证，不开放真实购买。
- H6 依赖 H5 产生的真实订单样本与 H3 的告警通道；不能只用 mock 订单演练。
- 若 `T+10` 资质仍未下发：H2/H3/H4 照常完成，H5/H6 顺延，支付入口保持关闭，**不要**用个人收款码或第三方代收过渡。
- 每项完成后在 `docs/manual-tasks.md` 对应条目标记 `☑` 与日期，并在 8.8 的台账中登记；未登记视为未完成。

### 8.2 H1 微信商户资质与证书办理

**负责角色**：`PO` 主责（入驻、类目、合同、对外沟通）；`BE` 负责证书配置与联调；`OPS` 负责域名、HTTPS 与回调可达；`FIN` 负责对公账户与结算信息。

**前置依赖**：

- 营业执照主体与站点运营主体一致；法人身份证在有效期内；对公账户可正常收款。
- 域名已完成 ICP 备案且 HTTPS 有效；微信要求回调为 `https://` 且不带端口。
- 已认证的服务号/小程序 AppID，并与商户号完成绑定。
- H4（法务）不阻塞 H1 申请，但**公开收款前必须完成**。

**所需材料与凭据**：

| 材料/凭据 | 用途 | 保管要求 |
| --- | --- | --- |
| 营业执照、法人身份证、对公账户信息 | 商户入驻与结算 | 仅上传商户平台，文档只记主体名称 |
| 商户号 `WECHAT_MCH_ID` | 下单与查单 | 文档可记后四位 |
| AppID `WECHAT_APP_ID` | 绑定商户号 | 文档可记前四位 |
| API 证书 `apiclient_key.pem` + 序列号 `WECHAT_MCH_SERIAL_NO` | API v3 请求签名 | 私钥只进密钥库；文档记序列号后四位 |
| APIv3 密钥 `WECHAT_API_V3_KEY`（32 字节） | 回调 resource 解密 | 只进密钥库，丢失需重设 |
| 微信支付平台公钥 `WECHAT_PLATFORM_PUBLIC_KEY` | 回调验签 | 公钥可入配置，仍需防篡改 |
| 回调地址 `WECHAT_NOTIFY_URL` | 接收支付通知 | 固定为 `https://<域名>/api/billing/wechat/notify` |

**操作步骤**：

1. 在微信支付商户平台提交入驻：主体类型、经营类目选「虚拟服务/软件服务」，上传营业执照与法人信息。
2. 签约 **Native 支付**（扫码），确认费率与结算周期；记录签约回执号。
3. 申请 API 证书，下载 `apiclient_cert.pem` / `apiclient_key.pem`（私钥只可下载一次），记录证书序列号。
4. 设置 APIv3 密钥（32 位，避免特殊字符导致转义问题）；同时记录设置时间。
5. 获取微信支付平台公钥（注意区分「商户 API 证书」与「平台公钥」）。
6. 在商户平台绑定 AppID，确认 `AppID ↔ 商户号` 关系已生效。
7. 在部署环境注入 `WECHAT_APP_ID`、`WECHAT_MCH_ID`、`WECHAT_API_V3_KEY`、`WECHAT_MCH_SERIAL_NO`、`WECHAT_MCH_PRIVATE_KEY`、`WECHAT_PLATFORM_PUBLIC_KEY`、`WECHAT_NOTIFY_URL`，并确认 `PAYMENT_MOCK=0`。
8. 确认 Caddy/反代放行 `POST /api/billing/wechat/notify`，且该路径不经过会话鉴权；外网访问应返回业务错误（401/503）而不是 404。
9. 重启 API，用测试账号访问 `GET /api/billing/plans`，确认 `wechatConfigured=true`、`mock=false`。
10. 创建一笔测试订单（不支付），确认返回 `codeUrl`（`weixin://wxpay/...`），并观察 15 分钟后订单自动变为 `expired`。

**完成判定**：

- 商户号已生效、Native 产品已签约、AppID 绑定成功。
- `GET /api/billing/plans` 返回 `wechatConfigured: true` 且 `mock: false`。
- 测试订单能拿到 `codeUrl`，日志无 `wechat_order_failed`；未支付订单 15 分钟内自动关闭。
- 回调地址公网可达（非 404），且 `PAYMENT_MOCK` 在生产环境无效。

**失败与回退**：

- 类目审核不通过：按驳回原因补充「软件服务」说明或调整类目；期间支付入口保持关闭，用后台手动开通兜底。
- 证书序列号/私钥不匹配：重新下载证书并同步序列号；旧证书保留到新证书验证通过再销毁。
- APIv3 密钥遗忘：商户平台重设后同步环境变量；已履约订单不受影响，未解密的历史通知由对账补偿。
- 回调 404/超时：检查 Caddy 路由、`WEB_ORIGIN` 与中间件顺序，确认未被 `requireAuth` 拦截。
- 阻塞超过 10 个工作日：`PO` 升级商户平台客服，同时评估先上线「不含支付」的内测版本。

**记录与归档**：写入 `docs/ops/manual/M18-wechat-merchant-YYYYMMDD.md`，包含主体名称、商户号后四位、证书序列号后四位、类目、审核回执号、配置与验证时间、脱敏截图。私钥、APIv3 密钥、完整证书不得出现在文档、仓库、日志或聊天记录中。

**对后续开发与上线的影响**：H1 未完成时真实收款不可用，但 H2/H3/H4 可继续；H5/H6 必须等待。H1 完成后支付代码无需改动，仅需环境变量与证书；若更换运营主体，需重新走 H1 并重新配置回调与证书。

### 8.3 H2 SMTP 域名验证

**负责角色**：`OPS` 主责（DNS、服务商、告警）；`BE` 负责 `MAIL_*` 配置与 outbox 验证；`PO` 指定退信/投诉处理人。

**前置依赖**：域名 DNS 管理权限；发信服务商账号（阿里云邮件推送 / 腾讯云 SES / Resend 等）；建议使用独立发信子域（如 `mail.<domain>`）；生产域名与 HTTPS 已就绪。

**所需材料与凭据**：

| 材料/凭据 | 用途 | 保管要求 |
| --- | --- | --- |
| SPF / DKIM / DMARC 记录值 | 发信域认证 | 可记入文档，公钥可公开 |
| SMTP 主机、端口、加密方式 | 连接 | 文档可记主机与端口 |
| SMTP 用户名、授权码 | 发信认证 | 只进密钥库，文档记用户名 |
| `MAIL_FROM` | 发件人显示 | 可记入文档 |
| 退信/投诉处理邮箱 | 抑制与合规 | 可记入文档 |

**操作步骤**：

1. 在服务商创建发信子域，获取 SPF 与 DKIM 记录值。
2. 在 DNS 添加 SPF（`v=spf1 include:<服务商> ~all`）与 DKIM（selector 由服务商指定）；DMARC 先设 `p=none` 并填 `rua` 报告邮箱。
3. 在服务商控制台完成域名验证，等待 DNS 生效（`nslookup`/`dig` 检查 TXT）。
4. 创建发信地址，获取 SMTP 主机、端口、账号、授权码。
5. 注入 `MAIL_TRANSPORT=smtp`、`MAIL_HOST`、`MAIL_PORT`、`MAIL_SECURE`、`MAIL_USER`、`MAIL_PASS`、`MAIL_FROM`，重启 API。
6. 用新账号注册，确认 60 秒内收到验证邮件，链接可完成验证。
7. 连续发送 20 封测试邮件（注册/重置/任务完成/收据模板各若干），统计送达率与垃圾箱比例。
8. 检查 `/api/health`：`mail` 为 `smtp`，`mailBacklog` 为 0 或持续回落，`mailOldestMinutes` 不增长。
9. 触发一次「忘记密码」，确认重置邮件与链接可用；再确认同一任务重复完成只发 1 封。

**完成判定**：

- 注册后 60 秒内收到验证邮件；重置密码全流程可用。
- 20 封测试邮件送达率 ≥ 98%，且主要邮箱（至少 Gmail/QQ/163 各一）未进垃圾箱。
- SMTP 故障时注册仍返回 201，恢复后 outbox 在 5 分钟内补发。
- `/api/health` 的 `mail` 为 `smtp`，`mailBacklog` 不持续增长。
- 邮件头 `Authentication-Results` 显示 SPF 与 DKIM 通过。

**失败与回退**：

- DNS 未生效：先用 `MAIL_TRANSPORT=console` 维持内测，不开放「忘记密码」；DNS 生效后再切换。
- SMTP 认证失败/限流：检查授权码与发信地址，按收件域降低发送频率；必要时切换备用服务商（只改 `MAIL_*`）。
- 进入垃圾箱：复核 SPF/DKIM/DMARC，降低首日发送量并预热域名，清理硬退信地址。
- 邮件模板异常：保留 outbox 记录，修复模板后重放入队；不要在故障期清空 outbox。
- 服务商封禁：立即停发并切换备用通道；已入队邮件在恢复后自动重试，超过 5 次标记 `failed` 需人工重放。

**记录与归档**：写入 `docs/ops/manual/M17-smtp-domain-YYYYMMDD.md`，包含发信子域、服务商、DNS 记录截图、SMTP 主机端口、20 封测试统计、退信处理人、 `MAIL_FROM`。授权码不写入文档。

**对后续开发与上线的影响**：H2 未完成时注册与创作不受影响，但找回密码不可用、支付收据无法送达，H5 不能通过验收。上线后 SMTP 故障不阻塞业务，但 `mailBacklog > 50` 会触发告警；通知类邮件（任务完成）可降级，验证与重置邮件必须恢复后才能对外。

### 8.4 H3 Sentry 项目创建

**负责角色**：`OPS` 主责（项目、告警、通知渠道）；`BE` 负责 DSN 注入、release 与脱敏验证；`PO` 确认值班接收人。

**前置依赖**：Sentry 账号与组织（SaaS 需法务确认数据出境，否则用境内自建）；生产域名与发布流程；确定 release 规范（提交 SHA）。

**所需材料与凭据**：

| 材料/凭据 | 用途 | 保管要求 |
| --- | --- | --- |
| 后端 DSN `SENTRY_DSN` | 后端错误上报 | 可入部署环境，文档记后四位 |
| 前端 DSN `VITE_SENTRY_DSN` | 前端错误上报 | 构建时注入，文档记后四位 |
| `SENTRY_TRACES_SAMPLE_RATE` | 事务采样 | 建议 0.1 |
| `SENTRY_RELEASE` / `VITE_RELEASE` | 版本定位 | 使用提交 SHA |
| Auth Token（可选） | source map 上传 | 只进 CI Secret |
| Cron slug 与告警接收人 | 定时任务与通知 | 写入运维台账 |

**操作步骤**：

1. 创建 organization/project，区分 `production` 与 `staging` 环境。
2. 获取两个 DSN，分别注入后端与前端构建；`SENTRY_RELEASE`/`VITE_RELEASE` 使用提交 SHA。
3. 配置前端 source map 上传（仅上传、不公开），确认错误堆栈可读。
4. 创建 5 个 Cron monitor：`draft-cleanup`（1 小时）、`mail-worker`（15 秒）、`billing-orders`（5 分钟）、`expire-plans`（1 小时）、`db-optimize`（24 小时）。
5. 配置告警规则：5 分钟错误率 > 1%、API p95 > 2 秒、支付回调失败、审核降级、邮件积压 > 50。
6. 配置通知渠道（值班邮箱/群），确认至少两人可收到。
7. 在测试环境人为触发 500，确认 60 秒内可见事件且带 `requestId` 与 `release`。
8. 抽查事件载荷，确认检索不到 Key、Cookie、prompt、章节正文；检查面包屑已被过滤。
9. 停掉邮件 worker 或制造一次回调失败，确认 3 分钟内收到告警；恢复后确认告警自动关闭。

**完成判定**：

- 人为 500 在 60 秒内出现在 Sentry，tag 含 `requestId` 与 `release`。
- 6 类敏感字段抽查为 0 命中（Key、Cookie、Authorization、prompt、正文、邮箱授权码）。
- 5 个 Cron monitor 均为 active 且最近一次 check-in 正常。
- 四类告警可触发、可送达；Sentry 不可用时业务请求耗时无明显增加。

**失败与回退**：

- 数据出境未获批准：改用境内自建 Sentry，或清空 DSN 使全部 no-op；不得私自上线 SaaS 版。
- 事件量/成本过高：错误保持全采，事务采样降到 0.05；对高频噪声加 `ignoreErrors`。
- DSN 泄露：在 Sentry 轮换 DSN 并重新部署；旧 DSN 立即禁用。
- 告警风暴：先静音规则、修根因，再恢复阈值；禁止长期关闭支付相关告警。
- source map 泄露风险：只上传到 Sentry，不部署 `.map` 到静态目录。

**记录与归档**：写入 `docs/ops/manual/M12-sentry-YYYYMMDD.md`，包含组织/项目名、DSN 后四位、release 规则、5 个 Cron slug、告警规则截图、演练事件链接、值班接收人。

**对后续开发与上线的影响**：H3 未完成时支付不应上线（回调失败只能靠用户投诉发现），H6 缺少观测证据。Sentry 本身故障不影响业务（接口为 no-op 降级），但会失去定位能力；每次发布必须带 `release`，否则无法按版本回溯。

### 8.5 H4 法务终审 AI 标识文案

**负责角色**：`LEGAL` 主责（终审与书面确认）；`PO` 组织审阅包与跟进；`BE` 提供实现证据、按意见改文案并重跑导出测试。

**前置依赖**：用户协议/隐私政策/内容规范页面已上线；`docs/compliance.md` 为当前版本；可提供 TXT/DOCX 导出样例；章节留痕字段已有真实数据；审核分级与申诉流程草案已就绪（M16）。

**所需材料与凭据**：

| 材料 | 说明 |
| --- | --- |
| 审阅包 | `docs/compliance.md`、`LegalPage.tsx` 页面文案、TXT/DOCX 导出样例、响应头样例 |
| 实现证据 | `ai-label.ts` 的显式文案与机器可读格式、导出文首/文末、DOCX 核心属性、`chapters.ai_label_version` 抽查 |
| 流程文件 | 审核分级（pass/review/block）、拒绝文案、人工复核时限、申诉入口、留痕 180 天策略 |
| 确认方式 | 法务书面确认（邮件或签字 PDF），明确标识版本号 |

**操作步骤**：

1. `PO` 在 `T+0` 提交审阅包，明确需要法务确认的 5 个问题：标识文案、标识位置、版本号规则、留痕期限、申诉与复核流程。
2. `LEGAL` 逐项标注「通过 / 修改 / 不通过」，对拒绝文案与申诉路径给出最终措辞。
3. `BE` 按意见修改；文案与版本号**只改 `apps/api/src/ai-label.ts` 一处**，前端与导出不得硬编码。
4. 若属重大措辞变更：版本号从 `aigc-v1` 升到 `aigc-v2`，同步 `chapters.ai_label_version` 写入、前端展示、DOCX 属性与导出测试快照。
5. 确认留痕策略不少于 180 天，与 `npm run compliance:purge -- --days 180` 的默认值一致。
6. `BE` 重新导出 TXT 与 DOCX 各一份，抽查 20 章 `ai_generated=1` 且版本号一致，页面标识与导出一致。
7. `LEGAL` 书面确认最终版本；`PO` 归档确认件，随后才允许公开上线。

**完成判定**：

- 法务书面确认，且明确标识版本号（`aigc-v1` 或升级后的版本）。
- 书籍详情页、TXT 文首/文末、DOCX 封面/页脚、响应头 `X-AIGC-Label*` 四处文案与版本一致。
- 新生成章节 `ai_generated=1`、`ai_label_version` 为当前版本；抽查 20 章无缺失。
- 审核拒绝文案、人工复核时限、申诉入口与《内容规范》页面一致。
- 审核日志留存参数 ≥ 180 天，清理脚本已接入 cron。

**失败与回退**：

- 法务要求重大改版：暂停公开导出与生成入口（保留只读与已导出文件），改文案并升版本，重跑导出测试与章节抽查后再放开。
- 仅措辞微调：不升版本，记录变更说明与日期，重跑导出快照测试。
- 对「AI 辅助生成」定性有争议：升级到法务负责人与外部合规顾问，未定论前不公开上线。
- 已发布内容需要回溯：按 `ai_label_version` 筛选章节，批量重新导出并替换分发包；数据库无需改动，只重渲染。
- 页面与导出不一致：以 `ai-label.ts` 为唯一事实源，删除前端硬编码后重新发布。

**记录与归档**：写入 `docs/ops/manual/M16-legal-aigc-YYYYMMDD.md`，附法务确认邮件/签字件、版本变更记录（旧版本 → 新版本、变更点、生效日期）、导出样例存放路径。不得把法务个人信息写入仓库。

**对后续开发与上线的影响**：H4 是合规门槛，未通过**不得公开上线**。文案变更可能触发一次前后端发布（版本号变化），需预留 2–5 天；审核与申诉流程会影响客服工单与运营 SOP，需同步培训。

### 8.6 H5 首次真实小额支付联调

**负责角色**：`BE` 主责（下单、回调、履约、对账）；`PO` 负责测试账号与验收；`FIN` 确认金额、退款与对账口径；`OPS` 观察日志与告警。

**前置依赖**：H1、H2、H3 全部完成；测试账号邮箱已验证；准备最低价套餐的小额预算（creator 月付 ¥39）；生产/预发环境回调公网可达；数据库已备份。

**所需材料与凭据**：

| 材料 | 说明 |
| --- | --- |
| 测试账号 | 非管理员、`plan=trial`，邮箱已验证 |
| 扫码设备 | 可完成真实支付的微信账号 |
| 观测入口 | `/api/health`、Sentry、`orders`/`billing_events` 查询、`npm run billing:reconcile` |
| 凭证 | 无新增；复用 H1 的商户配置与 H2 的收据邮箱 |

**操作步骤**：

1. 记录基线：`users.plan='trial'`、`plan_expires_at` 为空、该用户无 `created` 订单；执行一次 `npm run db:backup`。
2. 登录测试账号 → 设置页（或书架）→ 打开升级弹窗 → 选择 creator / 1 个月，确认展示金额为 **¥39**（来自服务端价目表）。
3. 点击立即升级，确认返回订单与二维码；用微信扫码完成真实小额支付。
4. 支付后 5 秒内查询：`orders.status='fulfilled'`、`transaction_id` 非空、`users.plan='creator'`、`plan_expires_at` 约为当前时间 + 1 个月。
5. 验证限额立即生效：新建书上限与每日章节额度按 creator 计算。
6. 检查支付收据邮件：`mail_outbox` 对应记录为 `sent`，邮箱实际收到。
7. 重复回调：优先使用微信商户平台的「重发通知」；若不支持，则在沙箱重放 5 次，确认只履约一次、`plan_expires_at` 不变。
8. 伪造签名与金额篡改：**只在沙箱/本地 mock 环境执行**（真实环境不得篡改真实订单）——伪造 header 应返回 401 且订单不变；金额不一致应拒绝履约。
9. 运行 `npm run billing:reconcile -- --hours 24`，确认输出 0 差异、退出码 0。
10. 如财务允许，发起一笔退款验证人工流程（可选）；退款后不自动降级，按 `docs/billing.md` 记录并人工处理。
11. 保存订单号后四位、交易号后四位、前后方案、到期时间、对账输出与截图。

**完成判定**：

- 真实小额支付成功，5 秒内 `users.plan` 与到期时间正确，限额立即生效。
- 重复回调 5 次只履约一次，到期时间不被重复顺延。
- 伪造签名返回 401 且订单状态不变；金额不一致被拒绝（沙箱证据）。
- `billing:reconcile` 输出 0 差异；收据邮件送达。
- 日志与 Sentry 中检索不到私钥、APIv3 密钥、完整证书或二维码内容。

**失败与回退**：

- 已扣款未升级：等待 5 分钟主动查单补偿；仍失败则按 `fulfillOrder` 服务端流程人工补单并写 `billing_events`，**禁止**直接 `UPDATE users.plan` 跳过审计；保留微信交易号。
- 回调验签失败：检查平台公钥与原始请求体是否被网关改写；期间靠主动查单补偿，修复后重新验证一次。
- 金额不一致：立即关闭支付入口，核对价目表与订单快照；异常订单由 `FIN` 人工退款。
- 收据邮件未送达：不影响履约，按 H2 的回退处理，恢复后补发。
- 重复加时长：立即停止履约任务，核对 `billing_events`，回滚到期时间并登记缺陷。
- 用户投诉退款：按 `docs/billing.md` 人工退款流程处理，保留工单。

**记录与归档**：写入 `docs/ops/manual/M18-payment-first-live-YYYYMMDD.md`，记录订单号后四位、金额、交易号后四位、方案与到期时间前后值、回调次数、对账输出、邮件 outbox id、脱敏截图。二维码内容、密钥、完整证书号不得记录。

**对后续开发与上线的影响**：H5 未通过不得开放购买入口。通过后先灰度：只开放 creator 月付 24 小时，观察支付成功率、对账差异与告警，再开放 studio 与多月套餐。退款与对账需要 `FIN` 持续参与，不能只由开发处理。

### 8.7 H6 支付恢复演练

**负责角色**：`BE` 主责（注入故障、验证恢复）；`OPS` 见证告警与恢复；`FIN` 核对金额与退款；`PO` 签字确认演练通过。

**前置依赖**：H5 通过并产生至少 1 笔真实订单样本；H3 告警可用；`billing:reconcile`、`db:backup` 可执行；选择低峰窗口并提前通知。

**所需材料与凭据**：

| 材料 | 说明 |
| --- | --- |
| 演练清单 | 下方 6 个场景与预期结果 |
| 观测入口 | Sentry、`/api/health`、`orders`/`billing_events`、对账脚本输出 |
| 回滚手段 | 清空 `WECHAT_*` 并重启（下单返回 503，前端显示「暂未开通」）；必要时回滚上一版环境变量与密钥 |
| 数据保护 | 演练前 `npm run db:backup`，记录备份文件名 |

> 当前没有独立的支付功能开关：关闭购买入口以「清空 `WECHAT_*` + 重启」为准，`GET /billing/plans` 会返回 `wechatConfigured=false`。若需要秒级开关，另立开发项，不在本章范围。

**六个演练场景**（每个场景都记录注入方式、预期、实际、恢复时限、证据）：

| 场景 | 注入方式 | 预期结果 | 恢复时限 |
| --- | --- | --- | --- |
| 1 回调丢失 | 阻断/丢弃 `/api/billing/wechat/notify` 请求，正常支付 | 5 分钟内 `billing-orders` 主动查单补偿，订单转 `fulfilled` | ≤10 分钟 |
| 2 重复回调 | 商户平台重发通知 5 次，或沙箱重放 | 只 1 条履约事件，`plan_expires_at` 不变 | 立即 |
| 3 伪造签名 | 篡改 `Wechatpay-Signature/Nonce/Timestamp` | 返回 401，订单与方案不变，Sentry 记录 `wechat_notify_bad_signature` | 立即 |
| 4 金额篡改 | 沙箱构造 `amount.total` 与订单不一致 | 拒绝履约，订单保持 `created`，记录 `amount_mismatch`；已扣款则人工退款 | ≤30 分钟 |
| 5 对账差异 | **仅在预发/备份副本**把一笔已完成订单改为 `created`；生产只做只读比对 | `billing:reconcile` 输出 `[DIFF]`、退出码 1；副本上补单后差异归零 | ≤10 分钟 |
| 6 证书轮换失败 | 预发环境使用旧序列号/错误私钥重启 | 下单失败、回调验签失败并有告警；回滚旧配置后下单恢复 | ≤15 分钟 |

**操作步骤**：

1. 演练前备份数据库，记录开始时间、参与人、环境、当前支付配置版本。
2. 按表格顺序执行场景 1–6；场景 5 的状态修改只在预发/备份副本进行，生产环境仅运行只读对账并核对微信账单；每个场景结束后立即执行一次对账，确认无遗留差异。
3. 每个场景保存证据：Sentry 事件链接、关键日志片段（脱敏）、订单与 `billing_events` 查询结果、`billing:reconcile` 输出。
4. 场景 6 结束后，确认生产支付入口可用（下单返回 `codeUrl`），并再次对账。
5. 汇总问题清单：按「立即修复 / 上线前修复 / 后续迭代」分级，指定责任人与期限。
6. `PO` 与 `FIN` 在演练报告上签字；未通过的场景必须重跑。

**完成判定**：

- 6/6 场景结果符合预期，无重复加时长、无错误降级、无数据错乱。
- 每个场景都有告警或日志证据，且恢复时间满足表中时限。
- 演练结束对账 0 差异，支付入口验证可用。
- 报告已签字，问题清单中「立即修复」项清零。

**失败与回退**：

- 演练产生真实订单：立即停止注入，按 H5 流程处理该订单，必要时由 `FIN` 退款。
- 告警未触发：先修告警再重跑该场景，不得跳过。
- 数据不一致：以 `billing_events` 与微信账单为准人工核对；禁止直接改 `users.plan`。
- 证书回滚失败：恢复上一版环境变量与密钥并重启；仍失败则清空 `WECHAT_*` 关闭支付入口。
- 影响面扩大：立即停止演练、恢复备份、按事故流程通报；择低峰重排。

**记录与归档**：写入 `docs/ops/manual/M18-payment-drill-YYYYMMDD.md`，证据放 `docs/ops/evidence/YYYY-MM/payment-drill-<日期>/`（Sentry 链接、脱敏日志、对账输出、截图）。报告中不得出现密钥、完整证书或二维码内容。

**对后续开发与上线的影响**：H6 未通过则支付保持灰度或关闭入口；通过后才开放全部套餐与正式推广。演练发现的问题进入缺陷清单，修复后必须重跑对应场景；若涉及代码改动，重新走一次 H5 的最小验证。

### 8.8 记录与归档规范

**目录约定**（首次执行时创建，不在仓库中预建空目录）：

```text
docs/ops/
├── manual/                        # 每项人工任务的执行记录（Markdown）
│   ├── M18-wechat-merchant-YYYYMMDD.md
│   ├── M17-smtp-domain-YYYYMMDD.md
│   ├── M12-sentry-YYYYMMDD.md
│   ├── M16-legal-aigc-YYYYMMDD.md
│   ├── M18-payment-first-live-YYYYMMDD.md
│   └── M18-payment-drill-YYYYMMDD.md
└── evidence/
    └── YYYY-MM/                   # 截图、脱敏日志、对账输出、Sentry 链接清单
        ├── wechat-merchant-YYYYMMDD/
        ├── smtp-domain-YYYYMMDD/
        ├── payment-first-live-YYYYMMDD/
        └── payment-drill-YYYYMMDD/
```

**命名规则**：`<M 编号>-<主题>-<YYYYMMDD>.md`；同一天多次执行追加 `-2`、`-3`，不覆盖旧记录。证据目录与记录文件同名，便于互查。

**必填字段**（每条记录开头统一填写）：

| 字段 | 说明 |
| --- | --- |
| 执行时间 | 开始/结束时间（含时区） |
| 执行人 | 角色代码 + 姓名或工号（不写个人敏感信息） |
| 环境 | production / staging / sandbox |
| 外部回执 | 商户审核回执号、SMTP 工单号、Sentry 事件链接、订单号后四位 |
| 结论 | 通过 / 有条件通过 / 不通过 |
| 遗留问题 | 问题描述、等级、责任人、期限、关联缺陷单号 |
| 证据路径 | 对应 `docs/ops/evidence/...` 目录或外部链接 |

**敏感信息约束**：

- 私钥、APIv3 密钥、SMTP 授权码、完整证书、二维码内容只存密码管理器或部署密钥库。
- 文档与截图只允许出现：商户号后四位、证书序列号后四位、DSN 后四位、订单号/交易号后四位。
- 截图必须打码邮箱、手机号、密钥、二维码；日志片段只保留状态码与事件名。
- 违反约束的记录按安全事件处理，立即删除并轮换对应凭据。

**归档与保留**：

- 每项完成后 **24 小时内**补记录；H6 演练报告在 **3 个工作日内**完成签字归档。
- 资质与合同类回执保留至合同终止后 3 年；支付对账与演练记录保留 2 年；法务确认件长期保留。
- 发布前由 `PO` 检查台账：六项状态、证据路径、遗留问题是否清零；未归档视为该项未完成。

**人工任务台账**（与 `docs/manual-tasks.md` 同步维护，完成一项填一行）：

| 编号 | 状态 | 完成日期 | 负责人 | 证据路径 | 遗留问题 |
| --- | --- | --- | --- | --- | --- |
| H1 微信商户资质与证书 | ☐ | — | — | — | — |
| H2 SMTP 域名验证 | ☐ | — | — | — | — |
| H3 Sentry 项目创建 | ☐ | — | — | — | — |
| H4 法务终审 AI 标识 | ☐ | — | — | — | — |
| H5 首笔真实支付联调 | ☐ | — | — | — | — |
| H6 支付恢复演练 | ☐ | — | — | — | — |

### 8.9 对开发与上线的影响汇总

| 编号 | 未完成时的直接后果 | 可用的临时兜底 | 是否阻塞上线 | 对开发的影响 |
| --- | --- | --- | --- | --- |
| H1 | 无法真实收款，`/billing/plans` 返回 `wechatConfigured=false` | 关闭购买入口，后台手动开通 `users.plan` | **阻塞公开收款** | 无代码改动，仅环境变量与证书；换主体需重配 |
| H2 | 找回密码不可用，支付收据无法送达 | 保留 outbox 重试；console 模式仅限内测 | 阻塞「公开上线」与 H5 | 无代码改动；模板与重试已实现 |
| H3 | 支付回调失败只能靠投诉发现，H6 无证据 | DSN 置空为 no-op，业务不受影响 | 阻塞支付上线 | 每次发布需带 release；无业务代码改动 |
| H4 | 合规门槛未通过，AI 标识可能不合规 | 暂停公开导出/生成入口，保留只读 | **阻塞公开上线** | 文案改动可能触发一次前后端发布与版本升级 |
| H5 | 真实支付链路未验证，可能已扣款未升级 | 支付入口保持关闭；已付款订单人工补单/退款 | **阻塞开放购买** | 可能需要修复验签/履约缺陷后重跑 |
| H6 | 故障恢复能力未验证，事故时无处置依据 | 支付保持灰度或关闭入口 | 不阻塞内测，阻塞正式推广 | 发现的问题进入缺陷清单，修复后重跑 |

**发布门槛矩阵**：

| 发布形态 | 必须完成 | 可暂缓 | 说明 |
| --- | --- | --- | --- |
| 受邀内测 | H4（至少首轮意见） | H1、H2、H3、H5、H6 | 关闭支付入口；邮件走 console 并告知用户无法自助找回密码 |
| 公测（不收款） | H4、H2、H3 | H1、H5、H6 | 开放注册与创作，购买入口显示「暂未开通」 |
| 公开收款 | **H1–H6 全部** | 无 | 先灰度 creator 月付 24 小时，再开放全部套餐 |

**灰度与兜底**：

- 灰度顺序：creator 月付 → creator 多月 → studio；每档观察 24 小时。
- 观察指标：支付成功率、回调失败次数、`billing:reconcile` 差异数、`mailBacklog`、5xx 错误率、API p95。
- 任一指标异常：清空 `WECHAT_*` 并重启关闭购买入口（`wechatConfigured=false`），已支付订单继续由查单补偿与人工流程处理。
- 后台手动开通仅作为兜底，必须写 `billing_events` 或工单记录，禁止无记录直接改 `users.plan`。
- 月度复核：`npm run billing:reconcile` 0 差异、`npm run db:metrics` 无告警、演练问题清单无「立即修复」项。

**与里程碑的对应关系**：

| 里程碑 | 依赖的人工任务 | 判定 |
| --- | --- | --- |
| M0 合规门槛 | H4 | 法务书面确认 + 导出/页面标识一致 |
| M1 邮件可用 | H2 | 验证与重置邮件真实送达 |
| M2 可观测上线 | H3 | 500 事件 60 秒内可见且脱敏通过 |
| M3 导出升级 | 无（代码已完成） | DOCX 与 TXT 回归通过 |
| M4 支付上线 | H1、H5、H6 | 小额支付跑通、回调幂等、对账 0 差异、演练通过 |
| M5 Postgres 评估 | 无（持续评估） | 季度评审阈值与 runbook 就绪 |

---

## 九、用户端功能完善清单（2026-10-24）

> 本章是 2026-10-24 对 `apps/web` 的只读排查结果，用于后续排期、分工与针对性修复，不改变第一至第八章的结论。
> 图例：`API✅` 表示后端接口已实现，但前端没有入口或尚未调用。

### 9.1 排查范围与总体结论

**排查范围**：`apps/web` 全部 12 个页面、21 个组件与 hooks/lib，交叉核对 49 个 API 端点；基线为 157 例测试通过、typecheck 0 error。

**总体结论**：核心创作链路完整，但用户可感知的闭环仍有 **3 个 P0、13 个 P1、21 个 P2**，共 37 项。

| 等级 | 判定标准 | 数量 |
| --- | --- | --- |
| P0 | 阻断核心流程、可能丢失用户资产或导致账号死锁 | 3 |
| P1 | 核心流程不完整，或已承诺的能力没有入口 | 13 |
| P2 | 体验、一致性、可访问性与性能问题 | 21 |

**三个接口已实现但前端零调用**：`billingOrders`（订单历史）、`deleteChapter`（删除章节）、`regenerateChapter`（单章重生成）。

**已返回但前端未消费的字段**：保存接口的 `qc/metrics`、章节的 `aiGenerated/aiLabelVersion/aiModel`、通知的 `kind`。

**问题集中在六个主题**：编辑安全（丢稿）、操作闭环（删书/删章/重生成/打回）、状态反馈（加载/保存/导出/通知）、商业与合规入口（订单/协议/邮箱验证）、首屏内容错位（落地页 CRM 文案）、移动端与无障碍。

### 9.2 P0：阻断流程或存在数据风险（3 项）

| 编号 | 问题 | 证据 | 影响范围 | 改进方向 |
| --- | --- | --- | --- | --- |
| P0-1 | 已生成的书没有删除入口（`API✅`） | `Bookshelf.tsx:172-207` 只有草稿分支渲染「删除草稿」，正常书整卡是链接；`BookDetailPage.tsx` 无删除按钮；`api.deleteBook` 仅被 `Bookshelf.tsx:32`、`NewBook.tsx:340` 调用 | 试用（1 本）或创作者（3 本）达上限后，既不能新建也不能删除，账号直接死锁 | 详情页增加危险区「删除书籍」，输入书名二次确认；删除后回书架并刷新额度 |
| P0-2 | 工作台会静默丢稿 | `Workbench.tsx:89-93` 出现 409 冲突后自动保存永久跳过；全文无 `beforeunload` 或路由拦截；正文只存在 React state（`Workbench.tsx:20`）；`AppShell.tsx:9-13` 的导航可直接跳走 | 所有作者；防抖窗口内切页或关标签即丢失；冲突后不点「保留我的版本」就离开，整段手稿消失 | 离开确认 + 正文定时写 `localStorage` + 冲突态阻断提示 + 保存失败重试 |
| P0-3 | 加载失败后页面无限转圈 | `BookDetailPage.tsx:33-41` 失败只 `setError`，`163-169` 的 `!book` 分支直接返回 spinner，错误在 `277` 才渲染；`MetricsPage.tsx:18-29` 失败置空数据；`Bookshelf.tsx:94-100` 错误条与 spinner 并存 | 网络异常、书被删、访问他人书 ID 时只看到「正在打开/正在统计」，无错误文案与返回入口 | 统一 loading/error/empty 三态组件；错误态提供「重试 / 返回书架」 |

### 9.3 P1：核心流程不完整（13 项）

| 编号 | 问题 | 证据 | 影响范围 | 改进方向 |
| --- | --- | --- | --- | --- |
| P1-1 | 章节删除、单章重生成完全没有 UI（`API✅`） | `api.ts:112-114` 已封装但零调用；后端 `chapters.ts:155-212` 已实现；页面已承诺「每章可免费重生成 1 次」（`BookDetailPage.tsx:268`） | 书籍详情、工作台、章节树；免费用户直接损失已承诺权益 | 章节行 hover 菜单：进入工作台 / 重生成 / 删除；工作台头部也放「重生成本章」 |
| P1-2 | 订单历史与账单入口缺失（`API✅`） | `billingOrders` 零调用（`api.ts:150`）；后端 `GET /billing/orders` 已返回最近 20 条 | 支付后的订单号、金额、状态、到期顺延记录无处可查；退款与发票无据 | 设置页新增「订单与账单」区块，展示方案、金额、状态、支付时间 |
| P1-3 | 没有「打回/退回修改」，且「通过」失败静默 | `Workbench.tsx:191-202` 只有「通过本章」；`123-128` 的 `approve` 无 try/catch，失败后本地已改为「已通过」 | 审稿闭环缺一半；审稿结论「建议重写」无法落地为状态 | 补退回状态与接口；`approve` 失败回滚 UI 并提示 |
| P1-4 | 保存后质量门、指标、审稿报告不刷新 | 后端保存已返回 `qc/metrics`（`chapters.ts:136`），但 `api.ts:83-87` 未声明、`Workbench.tsx:66-74` 未使用；`humanEdited` 也不更新 | 作者依据旧报告判断是否达标，容易误判 | 保存响应带回 `qc/metrics` 并更新面板，或保存后静默重拉章节 |
| P1-5 | 局部重写不能「再来一版」或「放弃重试」 | `RewriteModal.tsx:96-112` 有结果后生成按钮消失；`Workbench.tsx:116-121` 按打开弹窗时的旧选区拼接 | 想换一版只能关闭重选；期间编辑正文会插错位置 | 结果区保留「再来一版 / 放弃」；替换前按当前选区重新定位 |
| P1-6 | 移动端工作台完全不可用 | 三栏固定：`ChapterTree` 268px、`ReviewPanel` 380px，均无响应式折叠（`Workbench.tsx:167-170`） | 390px 手机上正文区被挤为 0，无法写作或审稿 | 窄屏下章节树、审稿面板改为抽屉或底部 Tab |
| P1-7 | 未验证邮箱提示很弱、无全站引导 | 注册后直接进 `/app`（`AuthPage.tsx:24`）；`AppShell` 无横幅；入口仅在设置页 `Settings.tsx:250-263` | 未验证用户忘记密码、支付收据、任务完成邮件会静默收不到 | 顶栏常驻「邮箱未验证 · 重发」条，验证成功后提示 |
| P1-8 | 注册页无协议勾选、无协议链接 | `AuthPage.tsx` 无 checkbox，也未引用 `/terms`、`/privacy`；协议只出现在落地页页脚 | 合规风险：无法证明用户同意条款 | 注册必勾「已阅读并同意《用户协议》《隐私政策》」；设置页补协议入口 |
| P1-9 | 书架无搜索/排序；付费方案达上限不提示 | `Bookshelf.tsx:117-208` 直接 `map`；`canCreate` 只判 trial（`40-41`）；`user.limits.books` 已存在但未使用 | 多书作者找不到书；creator/studio 填完新建表单才被 403 | 加搜索与「最近更新/进度/待复审」排序；用 `limits.books` 提前提示并给升级 CTA |
| P1-10 | 生成进度不能跨页面或刷新恢复 | 仅 URL 带 `?job=1` 时才查任务（`BookDetailPage.tsx:43-52`），否则进度卡片不出现 | 用户看不到「正在生成」，误以为没跑而重复点击 | 进入详情页即查询该书的 `queued/running` 任务并订阅 |
| P1-11 | 落地页首屏仍是 B2B CRM 文案 | `Landing.tsx:65-67` 引入 `CrmHero/FeatureGrid/IntegrationWall/TrialSection`；`CrmHero.tsx:23` 写「面向 B2B 销售团队的客户管道系统」；`Landing.tsx:103` 页脚仍是 CRM 描述；主 CTA 是留资表单 | 新用户第一触点与产品无关，直接打击注册转化 | 整段替换为小说创作叙事，CTA 指向 `/register`，移除或改造线索表单 |
| P1-12 | 导出无加载/失败提示；免费版导出前无额度确认 | `BookDetailPage.tsx:216-229` 两个裸 `<a href>`；DOCX 的 413/429 会直接显示 JSON；首次导出即写 `exported_at`（`books.ts:776-786`），永久关闭免费重生成，但事前无确认 | 大文件导出像卡死；免费用户点一下 TXT 或 DOCX 就失去重生成权益 | 导出走 fetch + loading/失败提示；首次导出前明确确认「将失去重生成额度」 |
| P1-13 | 通知不可点击、无单条已读、失败静默 | `AppShell.tsx:56-91`：下拉不监听外部点击、条目不跳转（`Notification.kind` 未用）、无刷新；「全部已读」失败也本地置读（`71`）；铃铛无 `aria-label` | 全站顶栏；通知只能看不能处理 | 条目按 `kind` 跳转书籍或章节；补单条已读接口；失败回滚并提示 |

### 9.4 P2：体验与一致性（21 项）

**P2-A 状态与反馈**

| 编号 | 问题 | 证据 | 影响范围 | 改进方向 |
| --- | --- | --- | --- | --- |
| P2-1 | 指标页无空状态、无错误、无重试 | `MetricsPage.tsx:18-29` 请求失败置空数据；`55-151` 无空状态分支 | 0 章时图表空白无引导；失败后永久「正在统计」 | 补空状态、错误态与重试按钮 |
| P2-2 | 没有 404 页 | `App.tsx:61` 通配重定向首页；`/app/*` 未匹配时只渲染空壳 | 拼错 URL 被静默带回首页，用户不知道发生了什么 | 补 404 页面与「返回书架/首页」入口 |
| P2-4 | 使用原生 `confirm` 弹窗 | `Bookshelf.tsx:30`、`NewBook.tsx:336,352` | 与设计系统不一致，移动端体验差，无法聚焦管理 | 换统一确认弹窗，支持危险操作样式 |
| P2-5 | 多处错误被静默吞掉 | `Settings.tsx:59-68` 撤销 Key；`DiffModal.tsx:29-33,66-71` 版本加载/回滚；`ReviewPanel.tsx:160,169` 反馈；`AppShell.tsx:22,71` 通知 | 点了没反应，或以为成功其实失败 | 统一 toast + 失败回滚，关键操作记录错误码 |
| P2-6 | 按钮禁用无说明 | `Settings.tsx:192` Key 长度不足；`UpgradeDialog.tsx:410` 组合禁用；`BookDetailPage.tsx:244` 仅 trial 时有 title | 用户不知道为什么点不动 | 禁用时补原因文案或 tooltip |
| P2-13 | 支付过程状态提示不全 | `UpgradeDialog.tsx:127-129` 轮询失败静默；关闭弹窗即中止轮询；未配置支付无联系方式；未验证邮箱也发收据（`fulfillment.ts:102-119`） | 支付中、失败、过期缺少明确指引；关闭后无进行中订单入口 | 补支付中状态与失败原因；未验证邮箱先提示；订单历史承接关闭后的查询 |

**P2-B 表单与引导**

| 编号 | 问题 | 证据 | 影响范围 | 改进方向 |
| --- | --- | --- | --- | --- |
| P2-3 | 受保护路由不保留来源 | `App.tsx:29` 未登录一律跳 `/login`；`AuthPage.tsx:24` 登录成功固定回 `/app` | 打开深链后登录，无法回到原页面 | 记录 `location.state.from`，登录后回跳 |
| P2-7 | 新建向导是「假进度」 | `NewBook.tsx:630-633` 固定 70% + 阶段文案轮播；`372` 与 `633` 存在两套阶段文案 | 进度与真实任务无关，用户误以为卡在 70% | 改为真实任务阶段，或去掉百分比只显示阶段 |
| P2-8 | 表单错误不定位、错误常在视线外 | `NewBook.tsx:239-241` 只 `setErrors`，无滚动、聚焦或 `aria-invalid`；`454/467/506/571` 行内红字 | 长表单看不到出错字段，反复提交失败 | 首个错误滚动定位并聚焦，补 `aria-invalid` |
| P2-9 | 新建页离开保护不完整 | `NewBook.tsx:196-213` 仅 `beforeunload`；`351-354` 仅返回按钮 confirm | 通过侧栏导航离开时草稿保护失效 | 统一路由拦截，复用确认弹窗 |
| P2-17 | 演示账号明文预填并公开展示 | `AuthPage.tsx:10-11` 预填 demo 账号与密码；`181-186` 明文展示 | 生产环境误导用户，安全观感差 | 仅在开发环境预填，生产隐藏演示账号卡片 |
| P2-19 | 手机号仅格式校验，无验证码 | `AuthPage.tsx:104-118`；`routes/auth.ts:63` 注释明确「仅唯一校验，不做短信验证」 | 手机号可被随意占用，无法验证归属 | 需产品决策是否接入短信验证码 |

**P2-C 信息架构、合规与性能**

| 编号 | 问题 | 证据 | 影响范围 | 改进方向 |
| --- | --- | --- | --- | --- |
| P2-10 | 设定卡只能看摘要或改 JSON | `BookDetailPage.tsx:395-414` 只展示三行摘要；`425-462` 为纯 JSON textarea；`CanonPreview` 仅在新建页使用 | 非技术作者无法查看和编辑完整设定卡 | 详情页复用结构化预览，分字段编辑并保留 JSON 高级模式 |
| P2-11 | 卷蓝图无法预先编辑 | `BookDetailPage.tsx:323-330` 需 `volumeMeta` 存在才显示「编辑蓝图」；后端 `books.ts:417-420` 提示该卷尚无蓝图 | 只能先生成再校对，无法先定蓝图再开写 | 支持先生成卷蓝图，再触发正文生成 |
| P2-12 | 章节级 AI 标识未展示 | `BookDetailPage.tsx:348-364`、`Workbench.tsx:175-182` 未使用 `aiGenerated/aiLabelVersion/aiModel` | 逐章合规标识缺失，页面与导出口径不一致 | 章节行与工作台补 AI 标识与版本说明 |
| P2-14 | 无障碍缺失 | `Modal.tsx:32-51` 无 `role=dialog`、`aria-modal`、焦点陷阱；`Workbench.tsx:255` 去 outline；`AppShell.tsx:57-63` 铃铛无 label | 键盘与读屏用户无法正常使用弹窗和编辑器 | 补语义、焦点管理与可见 focus 样式 |
| P2-15 | 无暗色模式、无 i18n | `index.css:85-87` 写死 `color-scheme: light`；全量硬编码中文 | 夜间写作体验缺失，国际化成本后移 | 需产品确认是否纳入路线图，不在本期默认实现 |
| P2-16 | 大列表与长章节性能 | `BookDetailPage.tsx:306-370` 一次渲染全部卷章；`ChapterTree.tsx:29-54` 无折叠或虚拟化；`DiffModal.tsx:44` 全章 diff | 千章书籍首屏卡顿、滚动掉帧 | 分页或虚拟滚动；diff 按块加载 |
| P2-18 | 设置页信息不全 | `Settings.tsx:288-310` 无协议入口与发票信息；`281-282` 用量无口径说明 | 账单、协议、额度明细无处可查 | 补协议链接、发票说明与用量定义 |
| P2-20 | 顶栏无响应式导航 | `AppShell.tsx:38-53` 三个导航常显，无汉堡或折叠 | 375px 下导航、铃铛与头像互相挤压 | 窄屏改汉堡菜单或底部导航 |
| P2-21 | 试用到期后 DOCX 仍可导出，文案只提 TXT | `BookDetailPage.tsx:257` 文案只写「导出 TXT」；`books.ts:744-811` 导出无 `trialBlock` | 能力与文案不一致，用户不知道 DOCX 是否可用 | 需产品确认策略：禁用 DOCX 或同步文案与权益说明 |

### 9.5 跨项共性问题

1. **三态不统一**：loading / error / empty 没有统一组件，详情、指标、书架各自实现，失败后常见无限转圈。
2. **API 与 UI 脱节**：`billingOrders`、`deleteChapter`、`regenerateChapter` 后端完备但前端零调用；`qc/metrics`、`aiGenerated` 等字段已返回但未消费。
3. **关键操作缺确认、反馈、可撤销**：删除书、首次导出、`approve`、撤销 Key、反馈等，要么无确认，要么失败静默。
4. **移动端与无障碍是系统性缺口**：工作台固定三栏、顶栏无折叠、Modal 无焦点管理，不是单点问题。
5. **合规触点分散**：注册协议、邮箱验证、AI 标识、审核拒绝提示分别散落在不同页面，缺少统一的合规状态入口。

### 9.6 建议实施顺序

| 批次 | 范围 | 目标 | 粗估 |
| --- | --- | --- | --- |
| 第 0 批 | P1-11、P2-17、P2-21 | 修正首屏内容与明显错位，成本低、感知强 | 0.5–1 人日 |
| 第 1 批 | P0-1、P0-2、P0-3 | 解除账号死锁、防丢稿、错误可退出 | 2–3 人日 |
| 第 2 批 | P1-1、P1-3、P1-4、P1-5、P1-10、P1-12 | 补齐章节操作与编辑闭环 | 4–6 人日 |
| 第 3 批 | P1-2、P1-7、P1-8、P1-9、P1-13、P2-18 | 商业凭证、邮箱验证、协议与通知 | 3–4 人日 |
| 第 4 批 | P1-6、P2-A/B/C 其余项 | 移动端、表单引导、无障碍与性能打磨 | 4–6 人日 |

**如果只能先做三件事**：P0-1 删除入口、P0-2 丢稿保护、P1-11 落地页替换。三者分别对应「账号死锁」「资产丢失」「首屏误解」，都是低成本、高感知的修复。

### 9.7 待产品确认事项

1. 手机号是否接入短信验证码，还是维持「仅唯一校验」。
2. 试用到期后 DOCX 是否也禁用；当前能力可用，但文案只提 TXT。
3. 「打回/退回修改」的状态语义是什么，是否需要新增接口与通知。
4. 落地页的 CRM 组件是否属于其他产品线；若不是，整段替换为小说创作叙事。
5. 暗色模式与 i18n 是否在当前路线图内；不在则从本期范围剔除。

> 本章只记录问题与方向，不代表已排期或已承诺交付；确认后按 9.6 的批次拆分为可执行任务。