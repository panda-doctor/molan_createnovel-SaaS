# 后端接口与数据/记忆存储评估

> 进度更新：2026-10-23（第三轮）。落地定价与配额：14 天试用、手机号唯一、免费每天 1 章 + 导出前每章可重生成 1 次、创作者每书每天 6 章且修改不限；新增 `POST /books/:id/generate-next`，端点 42 → 43，测试 83 例 / 9 文件全绿。

结论先行：**核心创作闭环、边界能力、记忆一致性与定价权限均已补齐（43 个端点）**。剩余缺口只有「摘要人工编辑」与长程记忆；支付/自动升档仍未接入，创作者与工作室由后台改 `users.plan` 生效。

---

## 一、结论摘要

| 维度 | 状态 | 判断依据 |
|---|---|---|
| 接口完整性 | ✅ | 43 个端点覆盖注册（手机号唯一）→设定卡（可编辑）→建卷（蓝图可编辑）→逐章/整卷生成→审稿→改稿（防并发/记忆刷新）→重生成/删除→版本→导出 |
| 数据存储 | ✅ | SQLite 单文件 + 14 张表（新增 `generation_logs`）+ 外键级联 + 唯一约束；备份/校验脚本就绪 |
| 记忆存储 | ✅ 主链路 / ⚠️ 不可编辑 | 改稿/回滚置 `summary_stale` 并异步重算，生成前对近 3 章做 stale 补偿；摘要可查看、可重算，但不能手改 |
| 三者联动 | ✅ | 记忆写入覆盖生成、重生成、人工改稿、回滚四条路径；stale 标记作为最终一致性兜底 |
| 定价与配额 | ✅ | 14 天试用、免费每天 1 章、导出前每章可重生成 1 次、创作者每书每天 6 章；配额按东八区自然日预留/释放 |
| 前端可用性 | ✅ 主链路 / ⚠️ 局部 | 定价文案、注册手机号、设置试用状态、书架/详情页配额提示均已接；删除/单章重生成仍缺页面按钮 |
| 测试保障 | ✅ | 83 例测试（9 文件）全通过、typecheck 0 error；smoke 14/14（上次记录，未复跑） |

---

## 二、后端接口清单与完成状态

### 2.1 端点总览（43 个）

| 模块 | 端点数 | 端点 | 状态 |
|---|---|---|---|
| 认证 `auth` | 7 | `POST /register`、`/login`、`/logout`、`/verify-email`、`/forgot-password`、`/reset-password`、`GET /me` | ✅ |
| 账号 `me` | 5 | `GET /notifications`、`POST /notifications/read`、`POST /verification-email`、`GET /export`、`DELETE /` | ✅ |
| 凭据 `credentials` | 3 | `PUT /`、`DELETE /`、`POST /test` | ✅ |
| 书籍 `books` | 12 | `GET /`、`POST /`、`GET /:id`、`PATCH /:id`、`DELETE /:id`、`POST /:id/plan`、`POST /:id/generate`、**`POST /:id/generate-next`**、`GET /:id/metrics`、`GET /:id/export`、**`PATCH /:id/canon`**、**`PATCH /:id/volumes/:volumeIndex`** | ✅ |
| 章节 `chapters` | 11 | `GET /:id`、`PATCH /:id`、`GET /:id/versions`、`GET /:id/versions/:no`、`POST /:id/rollback`、`POST /:id/rewrite`、`POST /:id/approve`、`POST /:id/feedback`、**`DELETE /:id`**、**`POST /:id/regenerate`**、**`POST /:id/summary`** | ✅ |
| 任务 `jobs` | 3 | `GET /`、`GET /:id`、`GET /:id/events`（SSE） | ✅ |
| 留资 `leads` | 1 | `POST /` | ✅ |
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
| 连接级 PRAGMA | `journal_mode = WAL`（读写并发）、`foreign_keys = ON` |
| 主键 | 应用层 `randomUUID()` 生成 TEXT |
| 时间 | ISO-8601 字符串（TEXT），UTC 存储 |
| 结构化字段 | JSON 序列化后存 TEXT（无 JSONB、无数组类型） |
| 访问层 | `db.ts` 的 `one/many/exec`（同步）+ `data/` 下的 `DataStore` 异步适配（当前仅 auth/leads 走适配层） |
| 迁移方式 | 启动时 `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... ADD COLUMN` 包裹 try/catch 的轻量迁移；**无 migration 文件、无版本表** |
| 备份 | `VACUUM INTO` 在线快照 + `db:verify` 完整性校验 |

### 3.2 表结构（13 张）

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

### 3.3 存储设计的三个特征

1. **JSON 列承担半结构化数据**：`canon_json`（世界观/角色/铁律）、`chapter_plan`（章号→任务）、`qc/review/metrics_json`、`events.props`。查询不依赖 JSON 内部字段，只整块读写。
2. **幂等靠唯一约束而非事务锁**：`UNIQUE(book_id, chapter_index)` + `ON CONFLICT DO NOTHING`，重复触发同一卷不会产生重复章节。
3. **无显式事务边界**：章节与 v1 版本是两条独立 `exec`，进程在中间崩溃会留下"有章节无版本"的状态（下次生成会补写 v1）。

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
路由层（43 端点）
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
SQLite（WAL，13 表）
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
| 导出 | ✅ TXT | ✅ | — | ✅ 完成（docx 未做） |

### 5.3 完成度判定

| 层面 | 判定 |
|---|---|
| **接口层** | 43 端点，核心闭环、边界能力、2.3 的 4 项缺陷与定价配额全部落地；剩余缺口只有摘要人工编辑与长程记忆，约占设计面 3% |
| **前端层** | 主链路可用；设定卡/卷蓝图编辑、记忆状态与手动重算、冲突处置、失败明细、试用/配额提示均已接页面；删除章节与单章重生成仅有 API 封装 |
| **存储层** | 满足当前单机规模；缺 migration 版本管理、事务边界；并发写已有应用层乐观锁 |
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
| 支付与自动升档 | 目前仍由后台修改 `users.plan`；定价页 CTA 指向注册 |
| 手机号归属验证 | 按确认口径只做格式 + 唯一；如需真正防批量注册，需接入短信验证码服务 |
| 工作室配额 | 保持不限，未按席位做细分限额 |