# 墨阑 novel-saas 工程基线

> **最后核验**：2026-11-17（新增生成稳定性与取消）　**代码快照**：`ffd52be` 之后；其余章节仍为 2026-10-29 口径
> **核验方式**：静态阅读 + 本机实测（三包 `tsc --noEmit`、Vitest 全量、只读 SQLite 盘点）
> **标记约定**：**【核验】**有代码或命令依据；**【推断】**由结构合理推导；**【未知】**仓库内无依据
> **行动清单**：未完成与优化项见 [`backlog.md`](backlog.md)（按优先级与批次组织）。
> 本文是"当前态"基线；历史快照（onboarding / admin 系列 / incident / remediation / plan）已于 2026-11-11 清理，需要时从 git 历史取回。

---

## 0. 一页纸

| 项 | 结论 |
|---|---|
| 是什么 | 面向个人网文作者的 **AI 长篇创作工作台**：一句设定 → 锁定设定卡（canon）→ 按卷/章生成 → 质量门 + 审稿 + 自动重写 → 三栏改稿台 → 导出 TXT/DOCX |
| 不是什么 | 全站没有阅读器、书城、发布/投稿端点，导出即终点。【核验】路由清单（§12.1）、`apps/api/src/routes/books.ts:935-1002` |
| 谁在用 | 同时维护 1–3 本书的个人作者；工作室档支持 6 本与批量导出【核验】`apps/api/src/plans.ts:24-28` |
| 怎么收费 | 订阅制：试用 14 天 / 创作者 ¥39/月 / 工作室 ¥199/月；**BYO Key**，平台不代付 token【核验】`apps/api/src/billing/plans.ts:38-70`、`README.md:7` |
| 技术形态 | TypeScript 全栈；React 18 + Vite 8；Express 4 + zod；`node:sqlite` 单文件（WAL）；无 ORM / Redis / 消息队列；单进程单写【核验】三个 `package.json`、`apps/api/src/db.ts:9-19` |
| 核心资产 | `packages/engine`：提示词构建、QC 硬门、审稿解析与判定、文风/群像/取向、指标（纯函数，被单测与黄金集锁定）【核验】`packages/engine/src/index.ts:1-11` |
| 规模 | **94 个 API 端点 / 25 张表（+ `customer_users` 视图）/ 90 个测试文件、626 例**【核验】§12（2026-11-21 复核） |
| 跑起来 | `npm install && npm run seed && npm run dev` → API :8787 + Web :5173；`demo@molan.app / demo1234`【核验】`README.md:14-20` |
| 最大风险 | 单实例不可扩容且无优雅停机（§13） |

---

## 1. 产品与业务边界

### 1.1 定位

把旧 n8n 流水线 `../workflows/novel-volume-prod.js`（42KB，仓库外）产品化后的 Web 应用【核验】`README.md:3`、文件实查。

- **目标交付物**：作者愿意署名的初稿 + 可控的改稿台，而不是"一键成书"。
- **成本模型**：用户在设置页绑定自己的国内厂商 API Key，服务端加密托管；未绑定则进入演示模式，返回固定演示稿并在 UI 明示【核验】`README.md:7,22-23`、`apps/api/src/routes/credentials.ts:19-38`。
- **合规交付**：正文导出带 AI 生成声明（TXT 文首/文末、DOCX 封面/属性/页脚、响应头与库内字段）【核验】`apps/api/src/ai-label.ts`、`apps/api/src/export/book-export.ts:78,94`、`apps/api/src/export/docx.ts:60-66,96-98,125`。

### 1.2 方案与限额（唯一事实源）

| 方案 | 书数 | 每本每天章数 | 每卷章数 | 免费重生成 | 价格 |
|---|---|---|---|---|---|
| 试用 trial | 1 | 1（新章 + 重生成合计） | 3 | 每章 1 次，计入每日额度 | ¥0，14 天 |
| 创作者 creator | 3 | 4 | 18 | 不限，不计入每日额度 | ¥39/月（3 月 105、12 月 358） |
| 工作室 studio | 6 | 6 | 30 | 不限，不计入每日额度 | ¥199/月（3 月 537、12 月 1790） |

【核验】`apps/api/src/plans.ts:8-28`、`apps/api/src/billing/plans.ts:38-70`。限额只在 `PLAN_LIMITS` 定义，售卖文案与应用内购买弹窗由它派生；服务端在建书、建卷、生成时强制。

### 1.3 验收闭环

新用户 30 分钟内完成：注册 → 绑定 Key → 建书 → 生成一卷 → 编辑 → 导出；重复触发同一卷 0 章新增；编辑生成新版本、可 diff、可回滚；单章失败不阻塞整卷【核验】`README.md:132-137`。

**明确不做**：阅读器、书城、章节发布、团队协作、平台代付 token。

### 1.4 超级账号与后台用户管理隔离（2026-11-17）

- `users.account_kind`：`customer`（普通客户）/ `super`（内部超级账号）；`account_kind='super'` 或 `unlimited=1` 均视为无限制。
- 超级账号仍保留 `users` 行，用于承载书籍/任务外键；但后台用户管理只读 `customer_users` 视图（`account_kind='customer'`），超级账号不会出现在列表、搜索、详情、改方案、停用、删除、补额度中（按 404 处理）。
- `users` 与 `admin_users` 是两套独立账号域：同一邮箱可以分别存在于 C 端与后台管理员表，密码/状态/角色互不同步；后台用户管理不展示管理员身份。
- 只允许运维脚本设置：
  - `npm run internal:grant -- <email>`（设置 `account_kind=super`、`unlimited=1`、`plan=studio`、`status=active`、清空到期）
  - `npm run internal:revoke -- <email>`
  - `npm run internal:show -- <email>`（排查两表是否存在同名账号、是否进入客户视图）
  - `INTERNAL_NEW_PASSWORD=... npm run internal:reset-password -- <email>`
- 当前超级账号由管理员登记（不在仓库中记录邮箱/密码）。
- 保留：登录/会话安全、限流、内容审核与 AI 标识、结构校验（总章数 5–1000、每卷 3–30、每章 1800–2600）、BYO API Key；超级账号调用 `/billing/orders` 返回 403 `unlimited_account`。
- 后台看板的用户数/新增用户/用户趋势按 `customer_users` 统计；书籍、章节等内容指标暂不按账号域过滤。

### 1.5 题材画像与防系统流污染（2026-11-17）

- **旧问题**：canon 骨架全局固定 `worldview.power_system`，硬性要求“能力的代价”；章节 `canonSlim` 每章注入 `power_system`、`ledgerFor` 生成【金手指账本】。即使现实/情感题材，模型也会被逼出系统/金手指。
- **新建页默认题材是 `都市校园·系统流`**，且建书成功后未清草稿，`clientToken` 复用会静默返回旧书；这是“新书写出旧系统流设定”的直接数据链路。
- **修复**：
  - 新增 `packages/engine/src/genre-profile.ts`：按题材/主题判定 `realistic | speculative | system`，决定是否有力量体系、是否允许系统面板。
  - canon 按画像选择骨架/要求：现实向无 `power_system` 且禁止系统/面板/金手指；幻想向可有力量但禁止游戏系统；仅系统流允许面板/任务/积分。
  - 单章注入前用 `projectCanonForPrompt` 投影：现实向删除 `power_system`、过滤系统 UI 规则；`ledgerFor` 对无力量体系返回空串。
  - `validateCanon(canon, profile)`：现实向带力量体系或系统 UI 规则 → `canon_invalid`。
  - `mockCanon/composeChapter` 按题材生成；现实/幻想演示正文不再出现“系统面板”句。
  - 新建页题材默认空、必须选择；`DRAFT_VERSION=2` 丢弃旧草稿；canon 完成后清草稿；`?new=1` 强制空白。
  - `POST /books` 同 `clientToken` 但 title/genre/topic/coreSetting 不同 → `409 client_token_conflict`，不再静默返回旧书。
  - 全局提示词段拒绝具体故事专名与写死的 `power_system`/系统面板结构。

---

## 2. 技术栈与运行形态

| 层 | 选型 | 依据 |
|---|---|---|
| 语言/工程 | TypeScript（`strict: true`）、npm workspaces、Node ≥ 22 | `tsconfig.base.json:6`、根 `package.json:7-10,35-37` |
| 后端 | Express 4.21 + zod 3.24；**无构建步骤**，生产用 `tsx src/index.ts` 直跑 TS | `apps/api/package.json:7-11`、`deploy/Dockerfile` |
| 数据库 | `node:sqlite` 的 `DatabaseSync`；WAL、`busy_timeout=5000`、`synchronous=NORMAL`；裸 SQL | `apps/api/src/db.ts:9-19` |
| 前端 | React 18.3 + Vite 8.3 + Tailwind 4.3 + react-router 7.18 + recharts | `apps/web/package.json:12-31` |
| 状态管理 | 仅 `AuthProvider`（Context）+ 页面局部 state + localStorage 草稿；无 Redux/Zustand/React Query | `apps/web/src/hooks/useAuth.tsx`、`apps/web/src/lib/chapterDraft.ts` |
| 实时进度 | SSE（`EventSource`）+ 前端 3s 轮询兜底 | `apps/api/src/routes/jobs.ts:64-94`、`apps/web/src/hooks/useJobStream.ts` |
| 认证 | scrypt 密码哈希 + HMAC-SHA256 签名 Cookie | `apps/api/src/crypto.ts:13-25,63-95` |
| 凭据加密 | AES-256-GCM 信封加密（`iv.tag.ciphertext` base64） | `apps/api/src/crypto.ts:27-48` |
| LLM | DeepSeek `/chat/completions`（JSON mode 可选），3 次尝试、指数退避 | `apps/api/src/llm.ts:42-125` |
| 内容审核 | 关键词兜底（默认）+ 阿里云适配器 + `off` | `apps/api/src/moderation.ts`、`config.ts:30-35` |
| 导出 | `docx` 9.14 + 自写最小 ZIP | `apps/api/src/export/docx.ts`、`export/zip.ts` |
| 邮件 | nodemailer + `mail_outbox` 重试 | `apps/api/src/mailer.ts`、`mail-outbox.ts` |
| 可观测 | 自写 JSON Lines 日志（字段脱敏）+ Sentry + `X-Request-Id` | `apps/api/src/logger.ts`、`observability.ts`、`http.ts` |
| 测试 | Vitest 5（node 环境；集成测试起真实 Express + 临时 SQLite） | `vitest.config.ts`、`apps/api/src/app.integration.test.ts:16-22` |
| 部署 | Docker 多阶段 + Compose（api + Caddy 自动 HTTPS） | `deploy/Dockerfile`、`deploy/docker-compose.yml` |

**运行形态（三条硬约束）**：

1. **单进程**：任务队列、SSE 事件、限流桶、DOCX 导出并发计数、**取消信号注册表**都在内存里（`apps/api/src/job-queue.ts`、`job-cancel.ts`、`routes/jobs.ts`、`rate-limit.ts`、`routes/books.ts`）。多实例部署时取消只能作用于本实例持有的任务。
2. **单写库**：SQLite 只允许 1 个 API 实例；`deploy/docker-compose.yml:1-4` 明确禁止 `replicas`/水平扩容。
3. **无优雅停机**：全仓没有 `SIGTERM`/`SIGINT` 处理（grep 0 命中）；重启只靠下次启动的 `recoverStaleJobs()` / `resumeInterruptedCanonJobs()` 收敛（`apps/api/src/index.ts`）。

无 ORM、无 Redis、无消息队列，属于**有意做减法**，取舍记录在 `README.md:121-128`。

---

## 3. 仓库与模块地图

```
novel-saas/
├── apps/api/src/
│   ├── app.ts index.ts config.ts        应用装配 / 启动 / 环境变量与生产守卫
│   ├── routes/                          auth · books · chapters · jobs · credentials · billing · leads · admin/*
│   ├── generation.ts canon.ts           生成编排（心脏） / 设定卡任务
│   ├── memory.ts volume-memory.ts       近程记忆 / 卷级长程记忆与人物状态
│   ├── prompt-store.ts prompt-eval.ts   提示词段版本化 / A/B 回放评测
│   ├── job-queue.ts quotas.ts plans.ts  进程内调度 / 额度台账 / 方案限额
│   ├── book-policies.ts                 书级策略（记忆窗口、群像配比、审稿尺度）
│   ├── db.ts data/                      SQLite DDL+轻量迁移 / 异步 DataStore（仅 auth、leads 使用）
│   ├── billing/ moderation/ export/     微信支付与履约 / 审核 / TXT·DOCX·ZIP
│   ├── admin/                           RBAC、菜单、审计、管理员会话、种子
│   └── crypto llm mail-* logger observability rate-limit http
├── apps/web/src/
│   ├── pages/                           15 个页面（落地页/书架/建书/详情/工作台/指标/记忆/设置/合规/法务…）
│   ├── components/                      marketing · workbench · billing · book · ui
│   ├── hooks/ lib/                      useAuth · useJobStream · useUnsavedGuard；api.ts + 纯函数
├── packages/engine/src/                 prompts · qc · review · metrics · cast · style · orientation · review-tone · segments
├── packages/engine/evals/               真实章节夹具 + 黄金集回归脚本
├── scripts/                             备份/校验/巡检/对账/冒烟/截图/提示词 CLI/评测
├── deploy/                              Dockerfile · docker-compose.yml · Caddyfile
└── .github/workflows/ci.yml             audit → typecheck → test → 黄金集 → build
```

**同级目录**：`../novel-regulation` 是管理后台**前端**（antd + zustand + echarts + pnpm），不在本仓、不在 `workspaces`、不在 compose 中。本仓只提供 `/api/admin/*`【核验】目录实查、`apps/api/src/routes/admin/index.ts:14-16`。

**分层实况**：`routes/*` 只做参数校验、权限与 HTTP 映射；`generation.ts` 是事实上的应用服务层；`engine/src` 无 I/O、无依赖，可被单测与黄金集逐字节锁定。`data/` 的异步 `DataStore` 只迁移了 auth / auth-tokens / leads 三处，其余仍是同步裸 SQL【核验】`grep "from './data'"`。

---

## 4. 数据模型与不变量

### 4.1 25 张表（`apps/api/src/db.ts`，与 `.data/novel.db` 实查一致）

| 域 | 表 | 作用 |
|---|---|---|
| 身份 | `users` `api_keys` `auth_tokens` `admin_users` `admin_audit_logs` | C 端账号 / 加密 Key / 一次性令牌 / 后台账号 / 后台审计 |
| 内容 | `books` `volumes` `chapters` `chapter_versions` `feedback` | 书（canon/策略/幂等键）/ 卷蓝图（含 `blueprint_source/error`）/ 章节 / 版本链 / 反馈 |
| 任务 | `jobs` `generation_logs` `notifications` | 任务与进度 / 额度台账兼续跑依据 / 站内通知 |
| 记忆与提示词 | `volume_summaries` `character_states` `prompt_segments` `prompt_eval_runs` | 卷概要 / 人物状态时间线 / 提示词版本 / A/B 评测 |
| 商业化 | `orders` `billing_events` `quota_grants` | 订单 / 支付审计 / 后台按日补额度 |
| 运维 | `llm_calls` `events` `mail_outbox` `moderation_logs` `leads` | 调用遥测（token/费用/finish_reason/error_code/attempts）/ 行为事件 / 发件箱 / 审核留痕（只存哈希）/ 留资 |

### 4.2 幂等靠约束，不靠"先查后写"

**13 条表内 `UNIQUE` + 6 条部分唯一索引 = 19 条**，关键的是：

| 约束 | 保证 |
|---|---|
| `chapters(book_id, chapter_index)` | 同一章只落一行；重复生成 `ON CONFLICT DO NOTHING` |
| `volumes(book_id, volume_index)` | 卷唯一 |
| `chapter_versions(chapter_id, version_no)` | 版本号单调唯一 |
| `jobs` 两条部分唯一索引（整卷 / 单章） | 同一卷或同一章同时只有一个活跃任务 |
| `books(user_id, client_token) WHERE client_token IS NOT NULL` | 建书重复提交只产生一本 |
| `orders.out_trade_no` / `transaction_id` / 一用户一未付单 | 支付幂等三道闸 |
| `mail_outbox.dedupe_key` | 邮件不重复发 |
| `prompt_segments(key, version)` + 每 key 一个 active | 提示词只追加，回滚=切 active |

【核验】`apps/api/src/db.ts:24,81,105,117,181,193,204,249-250,286,320,353,366,539-540,615,618,621-623,642-648`。

> 注意：约束是"最后防线"；应用层仍有少量先查后插（见 §13），并发下会撞唯一索引并抛 500。

### 4.3 状态机

| 对象 | 状态 | 说明 |
|---|---|---|
| `jobs` | `queued → running → succeeded \| failed` | `interrupted` 只是 `error_code`，不是状态【核验】`generation.ts:641-683` |
| `orders` | `created → paid → fulfilled` | 另有 `cancelled` / `expired`（15 分钟）【核验】`billing/fulfillment.ts:74-80,125-130` |
| `books` | `planning → ready` | 设定卡落库时切换；失败保留 `canon_draft_json` |
| `chapters` | `planned → generated \| needs_review` | 人工编辑置 `human_edited=1`；可被打回写 `review_note` |

半结构化内容用 JSON 列：`books.canon_json`、`books.story_graph_json`（画布位置 + 手动连线）、`volumes.chapter_plan`（`{"12":"本章任务"}`）、`volumes.chapter_beats`（结构化章节节拍：关系变化/冲突等级/结尾方式/钩子/人物/线索）、`chapters.qc_json/review_json/metrics_json/memory_json/prompt_versions_json`、`books.policies_json`。查询从不依赖 JSON 内部字段，只整块读写。

### 4.4 迁移方式

没有迁移框架：启动时执行 `CREATE TABLE IF NOT EXISTS` + 一串 `try { ALTER TABLE ... } catch {}` 补列（`db.ts:404-612`），索引在补列之后创建（`db.ts:638-649`）。**改表必须同时改 `scripts/db-verify.mjs` 的表清单**——`db-tables.test.ts` 会解析两处做断言，漏改即红。

---

## 5. 启动与请求链路

### 5.1 启动顺序（`apps/api/src/index.ts:11-30`）

```
assertSecureConfig()          生产：默认/过短密钥直接 exit(1)
createApp()                   只装配，不监听
recoverStaleJobs()            收敛上次残留的 queued/running（卷/章）
resumeInterruptedCanonJobs()  canon 单独续跑：已落库→收敛成功，否则重新入队
startDraftCleanup()           立即一次 + 每 1h；清理 24h 未处理的失败草稿
startMailWorker()             每 15s；outbox 重试
startBillingMaintenance()     立即 + 每 5min 查单 / 每 1h 到期降级
startDbMaintenance()          每 24h（无立即执行）：PRAGMA optimize + 保留期清理
startJobWatchdog()            每 60s；running 超 30min 未更新 → failed/job_timeout
app.listen(PORT)
```

所有定时器都 `.unref()`，不会阻止进程退出；但**没有信号处理**，部署重启时在飞请求与任务会直接中断。

### 5.2 中间件顺序（`app.ts:35-152`）

```
x-powered-by off → trust proxy(仅生产,1) → requestLogger(X-Request-Id)
→ CORS(webOrigin + adminOrigin, credentials) → express.json(1mb, 保留 rawBody)
→ cookieParser → /api/health → 业务路由 → (存在 dist 时)静态托管 + SPA fallback
→ 404 JSON → Sentry 错误处理 → 统一 JSON 错误处理
```

微信回调 `/api/billing/wechat/notify` 虽在 JSON 解析之后，但验签使用 `verify` 钩子保存的**原始字节**（`app.ts:46-51`、`routes/billing.ts:48`），不依赖重新序列化。

### 5.3 健康检查（`app.ts:54-111`）

- 真探测：`SELECT 1` + 一次幂等写入（`PRAGMA user_version` 写回同值）→ 库不可写也返回 503。
- 附带：磁盘剩余（<200MB 标 `degraded`）、任务积压、审核 provider、Sentry、邮件通道与 outbox 积压。
- 副作用：**每次健康检查都会写一次库**，高频拨测需注意。

### 5.4 两套会话（互不通用）

| | 用户 | 管理员 |
|---|---|---|
| Cookie | `molan_sid` | `molan_admin_sid` |
| TTL | 14 天 | 8 小时 |
| 签名载荷 | `{userId,exp,scope:'user',epoch}` | `{userId,exp,scope:'admin',epoch}` |
| 每请求查库 | 查 `users`，校验 `status='active'` 与 `session_epoch` | 查 `admin_users`，校验 `status='active'` 与 `epoch` |
| 吊销 | 登出 / 重置密码 / 后台停用自增 `session_epoch`，旧 cookie 立即 401 | 登出与本人改密自增 `session_epoch`，旧 token 立即作废；角色/禁用因每请求查库而立即生效 |

【核验】`apps/api/src/config.ts:89-90`、`crypto.ts:63-95`、`auth.ts:26-34`、`admin/session.ts:52-91`。

### 5.5 所有权与并发

- 所有 `:id` 路由经 `ownBook()` / `ownChapter()`（JOIN `books` 校验 `user_id`），不信任前端传的 `book_id`【核验】`routes/books.ts:95-97`、`routes/chapters.ts:28-33`。
- 章节保存用 `updatedAt` 做乐观锁：条件更新 0 行 → 409 并返回 `currentUpdatedAt`【核验】`routes/chapters.ts:115-139`。
- 回滚与 approve/reject **没有**乐观锁（`routes/chapters.ts:315-347,405-443`）。

---

## 6. 核心生成链路

### 6.1 三个入口

| 入口 | 适用 | 行为 |
|---|---|---|
| `POST /api/books/:id/generate` | 创作者/工作室，整卷 | 计算本卷未生成章号 → 按当日余额截断 → 入队 → 202 `{jobId, plannedChapters, truncated}` |
| `POST /api/books/:id/generate-next` | 试用（及逐章补写） | 只生成下一章 |
| `POST /api/chapters/:id/regenerate` | 单章重生成 | 覆盖正文并追加新版本（可回滚） |

【核验】`routes/books.ts:686-801`、`routes/chapters.ts:243-283`。

### 6.2 调度

- 内存队列 `pending[] + running Map`，按 `planRank`（studio 2 > creator 1 > trial 0）降序、同优先级 FIFO 派发；并发上限 `MAX_CONCURRENT_JOBS`（默认 2，范围 1–8）。
- 同一 `jobId` 重复入队被忽略；但"同一卷只允许一个活跃任务"由数据库部分唯一索引兜底。
- 重启：队列为空，`recoverStaleJobs()` 以 `generation_logs.status='reserved'` 为"还剩哪些章"的唯一事实源重建任务；没有 reserved 的判 `failed / interrupted`。canon 不写 `generation_logs`，由 `canon.ts#resumeInterruptedCanonJobs` 单独续跑。
- 看门狗：`startJobWatchdog()` 每 60s 扫 `status='running'` 且 `updated_at` 超过 `JOB_RUNNING_TIMEOUT_MS`（默认 30 分钟）的任务，`failJob(..., 'job_timeout')` 并释放该任务全部 `reserved` 额度。

【核验】`job-queue.ts:25-73`、`job-watchdog.ts`、`config.ts:27`、`generation.ts:641-683`。

### 6.3 设定卡（canon）

- 异步且入队：`enqueueCanon()` 现在走 `enqueueJob`（受 `MAX_CONCURRENT_JOBS` 与方案优先级约束、与同书任务串行）；不写 `generation_logs`（不占章节额度）【核验】`canon.ts#enqueueCanon`。
- 可恢复：`jobs.resume_state` 记录 `{ phase }`（prepared/generating/generated/persisting/requeued）；重启后 `resumeInterruptedCanonJobs()` 处理——canon 已落库则收敛为 succeeded，否则重新入队从头跑一次（唯一副作用是最后一次性写入，重跑幂等）。
- 去重：已有 `canon_json` → 409 `canon_ready`；已有活跃 canon job → 复用 `jobId`。
- 校验：`worldview`、`main_line` 非空；`protagonist_team.length >= 2`；`invariant_rules.length >= 3`。不合格 → 把半成品写 `books.canon_draft_json`，书保持 `planning`，前端可人工补齐后走 `PATCH /canon`【核验】`canon.ts:47-76`、`routes/books.ts:404-463`。
- 成功后写入占位卷结构（`chapter_plan: '{}'`）。

### 6.4 单章生产（`generation.ts:427-562`）

```
1 规范参数：wordsPerChapter = clamp(book, 1800, 2600)，target = ±10%
2 refreshStaleWindow()：近 3 章里 stale 的摘要先重算（每章一次 LLM）
3 取提示词段快照 segmentSnapshot()（供章节追溯）
4 取近 N 章摘要（N=书级策略，默认 3，0–10）
5 组装记忆文本：canonSlim + 群像 pickCast + 红线 + 金手指账本
                + 最近 5 卷概要（≤2000 字）+ 人物差异状态（≤800 字）
6 buildChapterPrompt → callLlm（temp .7 / 8192 tokens）
7 runQc()
8 审稿循环（最多 3 次审稿 / 2 次重写）：
     buildReviewPrompt → callLlm（JSON / 5000）→ parseReview → decide
     不通过且未到最后一轮 → buildRewritePrompt → callLlm（8192）→ 替换正文 → 重新 runQc
9 内容审核（chapter_output，落库前最后一道）
10 生成摘要与标题（800 tokens）
11 返回 draft：qc / review / metrics / rounds / status / promptHash / memoryTrace
```

单章状态：`pass ? 'generated' : 'needs_review'`；`pass = !qc.hard && p0Narrative === 0 && report`。

### 6.5 落库、幂等、额度与失败语义

| 动作 | 实现 |
|---|---|
| 首次落库 | `INSERT ... ON CONFLICT (book_id, chapter_index) DO NOTHING`；无 v1 版本时才补 `chapter_versions`（source=`ai`/`ai_demo`） |
| 重生成 | `UPDATE` 覆盖正文相关字段 + 追加 `ai_regenerate` 版本；强制 `summary_stale=0` |
| 额度 | 入队按章写 `generation_logs(status='reserved')`；成功 `done`、失败 `failed`；`generatedToday` 把 reserved 也算已用 |
| 整卷失败 | 单章失败不中断循环；全部因审核失败才判任务失败；其余情况任务仍 `succeeded` 并记录 `failures[]` |
| 卷收尾 | `compressVolume()`（失败不阻断）→ 站内通知 → 任务完成邮件 |

【核验】`generation.ts:241-322,565-640`、`quotas.ts:20-94`。

**幂等的用户可见效果**：重复触发同一卷 → 0 章新增；删除单章后重跑 → 只补该章；同内容重试不会产生重复行（这里没有 `client_token`，靠 `(book_id, chapter_index)` 唯一约束）。

### 6.6 进度与通知

`updateJob()` → `jobEvents.emit('job:<id>')` → SSE 快照（15s 心跳）；前端 `useJobStream` 在 `succeeded|failed|cancelled` 时关闭连接并停止轮询，任意 `onerror` 降级为 3s 轮询且**不再升级回 SSE**。任务完成写 `notifications` + `mail_outbox`（尊重用户开关）。

### 6.7 输出预算、截断与取消（2026-11-17）

- **预算**：集中在 `llm-budgets.ts`；实际 `max_tokens = min(调用点预算, 厂商 maxOutputTokens, LLM_MAX_OUTPUT_TOKENS)`。
- **错误语义**：`callLlm` 解析 `finish_reason`——`length` + 空内容 → `llm_budget`，`length` + 有内容 → `llm_truncated`，`content_filter` → `llm_blocked`；401/403 → `llm_auth`。auth/blocked/取消不重试；budget/truncated 放大 1.5 倍重试一次；空输出重试一次；其余最多 3 次。
- **可观测**：每次调用把 `finish_reason/error_code/attempts/reasoning_chars` 写入 `llm_calls`。
- **思考模式**：DeepSeek `deepseek-flash` / `v4-pro` 默认开启思考；生成时默认发送 `thinking:{type:"disabled"}`（`LLM_THINKING=off`）。实测出现过思考 18,720 字符、正文 0 字符的 `llm_budget`；`deepseek-chat` / `deepseek-reasoner` 不发该参数，代理不支持时 400 自动去掉重试。
- **蓝图**：真实模型必须输出覆盖全部章号的**结构化章节节拍**（关系变化/冲突等级/结尾方式/钩子），否则抛 `blueprint_failed/blueprint_incomplete`，**不写占位任务**；只有演示模式允许字符串 `mockBlueprint`；`volumes.blueprint_source` 记录 `llm|demo|manual|unknown`，历史占位文案在读取时识别为 `fallback`。`ensureVolume` 以 `volumes.chapter_plan` 非空为权威，(2026-11-18 修复) 不再依赖 `volumes_json` 的旧 meta——旧书重生成章节不会误触发蓝图、不会因蓝图失败把章节任务打挂。重生成失败在 Workbench 显示为可重试/可去模型设置的结构化卡片。
- **蓝图超时/去重/修复（2026-11-19）**：前端默认 20s 超时，但蓝图实际 23–25s；蓝图请求单独 420s，`planBook` 300s，rewrite/story check 180s。`regenerateVolumeBlueprint` 用 `blueprintForceInflight` 按 `book:volume` 复用并发请求。`parseBeatSheet` 拆分 hard/soft：缺章/核心字段/问句为 hard；强钩子相邻/超量、conflict 4 过早、结尾方式连续相同为 soft；`repairBeatSheet` 自动降级/轮换后落库，hard 才重试，重试仍 hard 才 `blueprint_incomplete`。新卷失败也记录 `blueprint_failed` 日志。
- **单章重生成归属（2026-11-19）**：Workbench 的 `generation` 保存 `{jobId, chapterId, chapterIndex}`；只有所属章节显示“重生成中”，ChapterTree 只在该章节行显示 spinner，任务完成只 hydrate 所属章节（切换页面期间的旧请求用 currentChapterIdRef 防止覆盖新章）。刷新页面后通过 `api.jobs(bookId)` + `findActiveChapterJob` 恢复当前章节仍在 queued/running 的任务，SSE 继续订阅，后端任务不会因刷新丢失。
- **取消**：`POST /api/jobs/:id/cancel`；`job-cancel.ts` 维护进程内 AbortController，排队任务移出队列并释放额度，运行中任务 abort 在飞 LLM 请求；`jobs.status='cancelled'` 为终态，SSE 立即关闭，`updateJob/failJob` 拒绝覆盖终态。

### 6.8 结构化章节节拍与结尾验收（2026-11-18）

- **问题**：只靠“不要每章悬念”的提示词，模型仍会复用高频套路（短信/新人物/凝视停顿）；`chapter_plan` 只有任务串，缺关系变化、冲突强度、结尾落点，也没有跨章结尾记忆。
- **数据**：`volumes.chapter_beats` 存 `ChapterBeat`：`relationship_change`（characters/from/to）、`characters`/`clues`/`scenes`（可选）、`conflict_level` 0–4、`ending.mode`（action/object/decision/emotion/reveal/quiet）+ `ending.note`、`hook`（null 或 intensity/kind/note/tied_to）。`chapter_plan` 仍由节拍派生字符串，UI 不变。
- **生成**：卷蓝图一次输出整卷节拍；`parseBeatSheet` 校验缺章/字段/结尾方式/关系变化/钩子分布，失败带问题重试一次，仍失败 `blueprint_incomplete`，不写占位。`buildChapterPrompt` 注入节拍与最近 3 章结尾；有节拍时不再用固定 `STRONG_HOOK_EVERY`。
- **分布**：强钩子 ≤ `ceil(章数/4)+1`、不能相邻、要求 `conflict_level≥3` 且 `tied_to` 含本章人物；低冲突日常章至少 1/3；`conflict_level=4` 只放卷末 25%；相邻结尾方式不得相同。
- **验收**：`inspectEnding` 对问句、无钩子省略号、短信/电话/新人物、与最近结尾同型做确定性检查；命中时只重写最后 1–2 段一次（`endingRepair` 预算 1200），失败保留原文。
- **审稿/重写**：`buildReviewPrompt` 带节拍、最近结尾和“不要因为章末没有强悬念判 P0”；`buildRewritePrompt` 继续带同一约束。
- **旧数据**：`chapter_beats` 为空的卷回落旧 `chapter_plan` + `endingGuidanceFor` + 最近结尾/结尾修复；旧章节不回改；手动编辑 `chapterPlan` 会清空该卷自动节拍，避免双源冲突。
- **范围**：`metrics.endingHook` 仅作看板启发式，不是质量门。

### 6.9 故事进度画布（2026-11-18）

- **页面**：`/app/books/:id/story`，入口在书籍详情「故事进度」；画布用 `@xyflow/react`，图片导出用 `html-to-image`。
- **思维导图画布**：根节点（书）→ 卷节点 → 章节节点；每卷占一行，**章节从左到右横向排列**（卷→首章、章→下一章的车厢链），卷可展开/折叠，默认只展开当前卷。每卷默认只显示前 6 章，余下用“还有 N 章”节点折叠，点节点/下拉可展开全部；卷节点汇总状态和强/轻/无钩子/同前数量。章节节点只保留章号/标题/目标单行/钩子徽标/“同前”重复提示；落点、场景、人物、线索、关系变化全部移入右侧详情。场景/人物/线索不再作为画布节点；手动因果/时间/伏笔/支线通过“剧情线”开关显示，默认关闭。
- **数据**：`GET /api/books/:id/story-graph` 返回 1..total 的全部规划节点（章节任务、状态、关系变化、人物、线索、场景、钩子、冲突等级）与 `books.story_graph_json` 的手动边；`PUT` 保存手动边（位置字段保留但导图不使用），校验章号、自连、重复边；`POST /story-graph/check` 做规则 + 可选 AI 结构检查，不写回图谱。
- **兼容**：旧卷无 `chapter_beats` 时 task 取 `chapter_plan`，人物回退关系人物，线索/场景为空；节点仍可画布/导出。旧书无 `story_graph_json` 时前端自动布局。
- **写作策略**：`memory/cast/review` 只影响后续正文与审稿，不推进/回退故事进度；UI 已明确该语义，审稿尺度折叠到高级。

### 6.10 跨卷连续性（2026-11-21）

- **问题确认**：真实书第 3/4/5 卷主题重复为“阴司代理人”；第 4 卷第 61 章与第 5 卷第 81 章都写“第一次渡化第四只厉鬼出现人格错乱”；第 6 卷又重新“首次发现城隍庙封印”。
- **根因**：`buildVolume` 只拿全书主线和全部阶段，不拿上一卷 `cliffhanger`/卷摘要/末章/人物状态；`volume_summaries` 只有第 5 卷成功，其余卷均因 `max_tokens=1200` 截断失败；卷末 `volume_cliffhanger` 写入后从未被下一卷消费。
- **交接包**：`volume-memory.ts#previousVolumeHandoff` 取上一卷 cliffhanger + 卷摘要（缺失时末 3 章摘要）+ 人物状态，限制 1800 字；`buildVolume` 注入卷蓝图，`buildChapterPrompt` 只在每卷第一章注入。
- **阶段**：`stageTextForVolume` 只传当前卷匹配的 stage，不再把全部阶段交给模型。
- **摘要**：`LLM_BUDGETS.memorySummary` 1200→4096；卷任务“章节已全存在”和单章完成整卷时也触发压缩；失败时用交接包 fallback；提供 `npm run memory:backfill -- --book <id> [--dry-run]` 补齐历史卷摘要。
- **范围**：旧正文不自动改写；后续卷使用交接包。已对当前书 dry-run 确认缺第 1、2、3、4、6 卷摘要。

### 6.11 跨章复写检测（2026-11-21）

- **实际案例**：《济世系统》第 12 章重生成时复制第 9 章末 3 段（砂锅外卖/周秉坤名片）；原 `inspectEnding` 只比较最后 12 个规范化字符，未识别整段复制。
- **检测**：`inspectDuplicateText` 对最近 3 章正文做规范化，比较本章最后 1600 字与最近 3 章最后 4000 字；连续 30 字相同即 `duplicate_text` hard。
- **生成链路**：命中后定向修复最后最多 3 段；修复后仍重复则抛错阻止落库；审稿重写后再检查一次，避免重写把重复带回来。
- **提示词**：`recentEndings` 从 160 字扩到 600 字，明确禁止连续复写 40 字以上原文/整段收尾。
- **修复数据**：第 9/12 章案例已用新链路重生成第 12 章并验证无 30 字重复；`regen:chapter` / `reset:from-volume` 脚本已加入。
- **注意**：30 字阈值针对中文长段落；只会拦住连续整段复写，不会因人物名、常用短语或同一道具出现而误报。

---

## 7. 质量门与审稿判定

### 7.1 硬门（`packages/engine/src/qc.ts:55-92`）

| 规则 | 阈值 | 判定 |
|---|---|---|
| 字数 | `text.replace(/\s/g,'').length`，**1800–2800**（含端点） | `<1800` 或 `>2800` → 硬伤 |
| AI 套话 | 12 词（仿佛/微微/缓缓/嘴角/眼眸/一丝/一抹/轻轻/低语/呢喃/下意识/不由自主）**合计真实出现次数** | `>3` → 硬伤（恰好 3 次通过） |
| 禁意象 | 8 条（路灯/天花板裂缝/屏幕亮/屏幕灭/屏亮/屏灭/屏幕的光/屏幕光） | `>0` → 硬伤 |
| 引号外"我" | 仅统计 `“”「」` 之外；`我` 在 `我们` 中也会计数 | `>0` → 硬伤 |

`runQc` 返回 `{wordCount, issues, hard, details, aiCount, imageCount, outsideQuoteCount}`，**没有 `pass` 字段**；调用方以 `!qc.hard` 判断。常量在 `engine/constants.ts:9-27`。

### 7.2 判定（`engine/review.ts:61-79`）

`decide(report, qc)` 输出 `{pass, p0Narrative, p0Raw, p1, lowDimensions, reasons}`：

- `pass = !qc.hard && p0Narrative === 0 && Boolean(report)`。
- **用词类 P0 被过滤**：`problem/location` 命中 13 个关键词（禁意象/意象/AI套话/引号外/用词/词汇…）的 P0 不计入 `p0Narrative`，因为审核模型常自行扩词表误判（`review.ts:29-42`）。
- 7 个维度低于 6 分**只记录不阻断**；`report.verdict`、P2、`p0Raw` 都不参与判定。
- 审稿 JSON 解析失败 → `report=null` → 保守判不通过。

### 7.3 重写循环与已知矛盾

- 循环 `round 0..2`：每轮先审稿；通过或到第 3 轮即停；否则重写。即 **最多 3 次审稿、2 次重写**。
- 重写提示词只带：上一版正文、QC 清零指令、P0 意见、细纲、红线、目标字数；**不带 canon/群像/账本**（`generation.ts:528-531`）。
- 审稿提示词带 canon/群像/人物状态/前文/红线，但**不带金手指账本**，却被要求判断"虚构能力结算"（`generation.ts:508-516`、`engine/review.ts:82-102`）。
- **字数口径已统一（2026-11-11）**：目标区间改为与 QC 硬门求交（`chapterTargetWords`），1800 字书目标 1800–1980、2600 字书 2340–2800，模型按目标写不会再被判硬伤。见 `apps/api/src/chapter-target.ts`。

---

## 8. 记忆体系

| 层 | 载体 | 注入方式 | 上限 |
|---|---|---|---|
| L1 全局设定 | `books.canon_json` | `canonSlim()` + `pickCast()` 按角色定位选 2–6 人 + 红线 + 金手指账本 | 见 `generation.ts:52-83` |
| L2 卷蓝图 | `volumes.chapter_plan / chapter_beats` | 当前章任务一句话 + 关系变化/冲突/结尾/钩子节拍 | — |
| L3 近程 | `chapters.summary` | 最近 N 章（书级策略 `recentChapters`，默认 3，0–10） | N 章 |
| L4 长程 | `volume_summaries` + `character_states` | 当前卷之前的最近 5 卷概要（总量 ≤2000 字）+ 每人最新一卷的差异字段（≤800 字） | 5 卷 / 2000 / 800 |
| 一致性 | `summary_stale` + `memory_json` | 改稿/回滚置 1；生成前 `refreshStaleWindow()`；后台异步重算；可手动重试 | — |

【核验】`generation.ts:440-467`、`memory.ts`、`volume-memory.ts:24-130`、`book-policies.ts:30-36`。

**可追溯**：每章落库 `prompt_hash`、`prompt_versions_json`、`memory_json`（只记段数/字数，不含正文），前端「记忆」页签与工作台可见【核验】`generation.ts:398-421,558-560`。

**泄底已修复（R7，2026-11-11）【核验】**：`volumeSummariesText(bookId, currentVolume)` 与 `characterStatesText(bookId, currentVolume)` 只取 `volume_index < currentVolume`；重生成第 N 卷章节时，第 N 卷概要与"本卷结局状态"都不会进入提示词。默认 Infinity 仅为兼容旧调用，生产调用由 `generation.ts` 显式传当前卷号。

---

## 9. 商业化、合规与安全

### 9.1 支付（微信 Native）

```
POST /api/billing/orders {plan, months}
 → 服务端价目表计价 → 取消该用户旧 created 单 → INSERT（一用户一未付单，冲突 409）
 → 微信 v3 Native 下单（RSA-SHA256）→ 返回 codeUrl 二维码
回调 POST /api/billing/wechat/notify（无需登录）
 → 原始字节验签（±5 分钟）→ AES-256-GCM 解密 resource
 → 查 out_trade_no → 金额校验 → transaction(BEGIN IMMEDIATE)
      UPDATE orders SET status='paid' WHERE status='created'   ← 幂等闸门
      UPDATE users SET plan, plan_expires_at=extendExpiry(...)
      INSERT billing_events + 收据邮件入 outbox
 → {code:'SUCCESS'}；失败返回 400 让微信重试
```

- 对账：每 5 分钟扫 24h 内 `created` 单，主动查单补履约；`CLOSED/REVOKED/PAYERROR` 置 `cancelled`【核验】`billing/maintenance.ts:16-91`。
- 到期：`plan_expires_at` 过 3 天宽限后降级 `trial`，每小时一次【核验】`billing/fulfillment.ts:136-151`。
- 未配置商户参数：下单 503，可后台手动开通；`PAYMENT_MOCK=1` 仅非生产可用【核验】`config.ts:52-60`。

### 9.2 内容审核与 AI 标识

- 场景：`book_input` / `canon_output` / `chapter_output` / `rewrite_output` / `prompt_override`；**`prompt_override` 只声明未调用**（`moderation/types.ts:1`）。
- 默认关键词兜底；外部审核超时降级为关键词并记 `degraded`；`off` 可关闭。
- 拦截：同步接口 422 `content_rejected`；生成任务映射为 `moderation_blocked` 失败码。
- AI 标识：`AI_LABEL_VERSION` 写入 `chapters.ai_*` 与 `generation_logs.ai_*`；TXT/DOCX/响应头三处声明【核验】`ai-label.ts`、`export/*`。

### 9.3 密钥、会话与边界

- 用户 Key：只存密文 + 后四位，永不回显；解密失败视为无 Key，回退演示模式【核验】`routes/credentials.ts`、`api-key.ts:10-19`、`llm.ts:45-52`。
- `MASTER_KEY`：64 位 hex 直接用，否则 `sha256(任意字符串)` 派生；**换钥即无法解密历史数据**，且无 `key_version` 双钥迁移（`crypto.ts:27-31`、`docs/deploy.md:45`）。
- 生产守卫：默认/过短密钥拒绝启动；`console` 邮件在生产不打印正文【核验】`config.ts:67-87`、`mailer.ts:49-56`。
- 缺口：无 CSRF token（依赖 `SameSite=Lax` + CORS 白名单）；限流只覆盖 9 处（登录/注册/找回/验证邮件/凭据测试/留资/后台登录），且为进程内按 IP；登录失败日志含邮箱【核验】§5.4、`rate-limit.ts`、`routes/auth.ts:196`。

### 9.4 导出保护

- DOCX：正文超 **300 万字** → 413；并发闸门全局 2、单用户 1（单本与批量共用，`export/slots.ts`）；批量导出仅工作室、≤10 本、合计 ≤300 万字。
- **TXT 同样做 3M 检查**（2026-11-11 补齐）：不再只判断 DOCX；`exported_at` 移到渲染成功之后写入，渲染失败不会锁死免费版重生成【核验】`routes/books.ts:931-1005`、`export/slots.ts`。

### 9.5 用量与费用（P1-A，2026-11-11）

- `llm_calls` 新增 `provider/prompt_tokens/completion_tokens/cost_micros/usage_estimated`：真实 usage 优先，缺失时按 `chars × 0.6` 估算并置 `usage_estimated=1`。
- 价格表在 `apps/api/src/llm-pricing.ts`：元/百万 token，带 `PRICING_VERSION`；**未知模型返回 null（只展示 token，不伪造费用）**，mock 记 0 元。
- 接口：`GET /api/me/usage`（总量 + 按模型 + 按书）、`GET /api/books/:id/usage`（单本 + 按章）；默认近 30 天，支持 `from/to`。
- 页面：设置页显示近 30 天 token / 估算费用；书籍详情侧栏显示单本成本。
- 口径：费用为估算值，最终以厂商账单为准；历史行（无 token）计 `legacyCalls`，不参与费用。

---

## 10. 管理后台

- **账号体系与 C 端完全分离**：`admin_users`（4 角色：super_admin / ops / support / finance；17 个权限码），角色→权限映射写在代码里，未知角色返回空权限（默认拒绝）【核验】`admin/permissions.ts:9-69`。
- **会话**：独立 Cookie `molan_admin_sid`、8 小时、签名带 `scope='admin'` + `epoch`；每请求查库，禁用/改角色/登出立即生效【核验】`admin/session.ts:52-91`。
- **审计**：写操作与业务写入**同事务**，`recordAudit` 失败即抛出，避免"改了没留痕"；登录失败/成功也记审计【核验】`admin/audit.ts`、`routes/admin/users.ts:243-259`。
- **已挂载的接口只有三组**：`/auth`、`/admins`、`/users`（10 个端点）【核验】`routes/admin/index.ts:14-16`。
- **菜单比接口多**：菜单还列了订单、提示词、审核日志、生成日志、质量反馈、线索、操作日志（`admin/menu.ts:17-40`），后台前端对应页面目前是占位；审计日志只有写、没有读接口。
- **阶段 2 行为**：用户列表/详情/改方案/禁用；改方案只更新 `users.plan`，**不设 `plan_expires_at`**，因此后台授予的方案不会自动到期（与支付履约路径不一致）【核验】`routes/admin/users.ts:245-258`。`must_change_password` 只在 profile 里回显，**服务端不拦截其他接口**。
- **部署缺口**：`ADMIN_ORIGIN` 被 `config.ts:14` 与 CORS 使用，但 `.env.example` 与 `deploy/docker-compose.yml` 都未提供；后台前端 `../novel-regulation` 不在 compose 中【核验】。

---

## 11. 运维与部署

### 11.1 形态

- `api`：Docker 多阶段构建，监听 8787，仅绑定 `127.0.0.1`；数据卷 `./data:/app/.data`（不挂卷=重建丢库）；日志 json-file 10MB×3。
- `caddy`：80/443，自动 HTTPS + HSTS/nosniff/frame-deny/referrer 头，反代到 `api:8787`。
- 单实例硬约束写在 compose 注释里；扩容前必须外置队列/SSE/限流（`docs/postgres-migration.md`）。

### 11.2 备份与恢复（已加密）

```
VACUUM INTO 临时明文 → PRAGMA integrity_check → AES-256-GCM 加密为 .db.enc → 删除临时明文
恢复：解密 → 校验 → 现库另存 .bak → 覆盖；MASTER_KEY 不匹配直接退出，现库不动
```

默认保留 14 份；`db:backup` / `db:restore` / `db:verify` / `db:metrics`。**MASTER_KEY 丢失 = 备份不可恢复**，必须与备份分开保管【核验】`scripts/db-backup.ts`。

### 11.3 保留期与巡检

- 自动清理四张表：`llm_calls` 30 天、`events` 90 天、已读通知 30 天、`generation_logs` 90 天；单表单批 5 万行；`RETENTION_DRY_RUN=1` 只统计【核验】`retention.ts:100-133`。`moderation_logs`、`admin_audit_logs`、`billing_events`、`mail_outbox` 目前不清理。
- 巡检：`db:metrics`（库/WAL/备份年龄/写锁 p95/积压）、`billing:reconcile`（差异退出码 1）、`smoke`、`audit`、`shots`/`visual`。

### 11.4 CI 与人工任务

CI（`.github/workflows/ci.yml`）：`npm ci` → 依赖审计（high/critical 失败）→ typecheck → `npm test` → 黄金集 → Web 构建；部署 job 只打印命令，不自动部署。

**上线前人工任务 20 项全部未勾选**【核验】`docs/manual-tasks.md:18-37`：服务器/域名/ICP、生产密钥、首次部署与冒烟、真实 Key 联调、备份演练、监控、法务与备案号、SMTP、微信商户、上线后观察。仓库内**没有证据**表明已真实收款或已公网运行。

### 11.5 本地演示库

`.data/novel.db`（2026-10-28）：2 个用户、2 本书、22 章、30 个版本、12 个任务、0 订单、0 管理员、83 次 LLM 调用。仅用于演示，不代表生产。

---

## 12. 质量基线与复核命令

### 12.1 本次实测（2026-11-17 复核，Node 24.21.0）

| 检查 | 结果 |
|---|---|
| `tsc --noEmit`（engine / api / web） | **0 error**（2026-11-11 复跑三个包） |
| `vitest run` | **90 files / 626 tests passed**（2026-11-21 本机全量，提升权限后运行） |
| API 端点 | **91** 个（auth 16 / credentials 5 / books 16 / chapters 13 / jobs 4 / billing 6 / leads 1 / admin 30）+ `/api/health` |
| 数据表 | **25**（新增 `quota_grants`；代码与本地库一致） |
| 唯一/部分唯一约束 | **19**（2026-10-29 口径，本次未复核） |

### 12.2 复现

```bash
node -v                                        # ≥ 22
npx tsc -p packages/engine/tsconfig.json --noEmit
npx tsc -p apps/api/tsconfig.json --noEmit
npx tsc -p apps/web/tsconfig.json --noEmit
npm test                                       # Vitest
npm run smoke                                  # 需 API 已启动 + demo 账号
npx tsx packages/engine/evals/run-eval.ts      # 黄金集（只断言 hard 与引号外我）
```

> **环境备注**：在 DSH Windows 文件沙箱内直接跑 Vitest 会在启动阶段失败——Vite 的 `optimizeSafeRealPathSync` 调用 `exec("net use")` 被以 `spawn EPERM` 阻断。提升权限后本次运行通过；普通终端无此问题。这不是测试失败。
>
> 端点计数：`rg -o "router\.(get|post|patch|put|delete)\(" apps/api/src/routes | wc -l`（合计 65，再加 `app.ts` 的健康检查 = 66；`app.get(/^\/(?!api).*/)` 是 SPA fallback，不计入）。

### 12.3 回归网的真实强度

- 提示词由 `packages/engine/src/fixtures/prompt-golden/*.txt` **逐字节**锁定（7 份夹具，canon 有完整版与最小版；卷概要提示词未入夹具），改文案必须显式更新夹具。
- 黄金集 `evals/run-eval.ts:39-44` 只比较 `hard` 与 `outsideQuoteCount`；`aiCount`、`wordCount` 虽写在 `expected.json` 却不参与断言，新增夹具也不报错。**不要把黄金集当成完整质量回归**。
- 单测/集成测试覆盖较好：幂等、乐观锁、支付履约、审核降级、权限矩阵、记忆窗口、额度截断都有真实 Express + 临时 SQLite 的用例。

---

## 13. 风险台账

> 除标注外均为**【核验】**（回读源码确认）。排序 = 先阻断/资损/安全，再正确性，再卫生。

| ID | 级别 | 问题 | 证据 | 影响 |
|---|---|---|---|---|
| R1 | P0 | **单实例 + 无优雅停机**：队列/SSE/限流/导出计数全在内存；无 `SIGTERM` 处理 | `job-queue.ts:25-27`、`index.ts:11-28`、`deploy/docker-compose.yml:1-4` | 不可水平扩容；部署重启会中断在飞任务与 SSE |
| R6 | P1 | **先查后插的竞态**：整卷/单章任务 INSERT 未捕获唯一约束；配额 check-then-reserve 非事务 | `generation.ts:152-203`、`routes/books.ts:736-745`、`db.ts:642-648` | 并发点击返回 500；日额度可超发 |
| R8 | P1 | **`DEEPSEEK_MODEL` 实际不生效**：原先摘要/记忆显式传 `deepseek-chat`，其余走默认；该变量只用于落库标记 | `llm.ts`、`generation.ts` | 已在 2026-11-05 多厂商改造中修复：按用户厂商/模型请求，`ai_model` 记录真实模型 |
| R9 | P1 | **续跑缺口**：最后一章 `markChapterLog` 与 `markJobLogs` 之间崩溃 → 无 reserved → 下次启动把已完成卷判 `interrupted` | `generation.ts:278-303,655-665` | 任务显示失败，但章节已在库里 |
| R11 | P1 | **后台与部署错位**：菜单多于接口（审计无读接口）；改方案不设到期；`must_change_password` 不强制；`ADMIN_ORIGIN` 未进 `.env.example`/compose；后台前端未部署 | `admin/menu.ts:17-40`、`routes/admin/index.ts:14-16`、`routes/admin/users.ts:245-258`、`config.ts:14` | 运营功能"看得见点不通"；方案可能永不到期 |
| R12 | P1 | **文档漂移**：表数 18/22/24、测试 379/415/436、端点 55/66、`prisma` 已删除、"无后台"已不成立 | 见 §14 | 误导新人，降低文档可信度 |
| R13 | P2 | **CSRF/限流/PII**：无 CSRF token；限流仅 9 处且进程内；登录失败日志含邮箱 | `app.ts:44`、`rate-limit.ts`、`routes/auth.ts:196` | 风险可控但不为零 |
| R14 | P2 | **前端状态恢复**：`VerifyEmail` 模块级标记不重置（二次进入永久转圈）；自动保存失败不重试；每次停顿即写一个版本；编辑器/页签 ARIA 不足 | `VerifyEmail.tsx:7,15-17`、`Workbench.tsx:233-249`、`chapters.ts:141` | 体验与版本噪声 |
| R15 | P2 | **保留期只覆盖 4 表**；黄金集断言偏弱；提示词常量多处重复（AI 词表/维度/阈值在 prose 里再写一遍） | `retention.ts:106-111`、`evals/run-eval.ts:39-44`、`constants.ts:42` | 长期增长与静默漂移 |

**做得好的地方（应保留）**：数据库约束承接幂等而非应用层"先查后写"；所有权校验统一走 `ownBook/ownChapter`；章节保存乐观锁；用户 Key 只存密文+后四位；微信回调验签 + 金额校验 + 条件更新幂等；AI 标识贯穿 TXT/DOCX/响应头/库；提示词白名单 + 只追加 + 加密 + 质量口径不可覆盖；备份"先校验再加密、恢复前再校验"。

> 说明：R6/R7/R9 的"影响"列是**代码路径推导**（并发窗口/章节号关系），仓库内没有对应的线上事故记录；其余条目均有直接代码或命令依据。

---

## 14. 文档漂移、阅读路线与开放问题

### 14.1 仍存在的文档漂移

| 文档 | 文档说法 | 实际 | 证据 |
|---|---|---|---|
| `README.md:116` | 记忆取"最近 3 章" | 可配 `policies.memory.recentChapters`，默认 3、范围 0–10 | `book-policies.ts:30-36` |
| `.env.example` | 未列 `ADMIN_ORIGIN` | 代码读取并与 CORS 联动 | `config.ts:14`、`app.ts:43` |
| `deploy/docker-compose.yml` | 只有 api + caddy | 后台前端 `../novel-regulation` 未纳入，`ADMIN_ORIGIN` 未注入 | 文件实查 |

> 历史快照类文档已于 2026-11-11 删除，不再维护对账表；数字口径以本文 §12 为准。

### 14.2 建议阅读路线

1. `README.md`（定位与验收）
2. 根 `package.json` + `tsconfig.base.json`（怎么跑）
3. `apps/api/src/app.ts` + `index.ts` + `config.ts`（请求与启动）
4. `apps/api/src/db.ts`（25 表与约束）
5. `apps/api/src/generation.ts`（生成编排，读透即懂产品）
6. `packages/engine/src/constants.ts` + `qc.ts` + `review.ts`（质量口径）
7. `packages/engine/src/prompts.ts` + `fixtures/prompt-golden/*`（提示词契约）
8. `canon.ts` + `job-queue.ts` + `quotas.ts` + `plans.ts`（任务、额度、方案）
9. `routes/books.ts` + `routes/chapters.ts`（业务规则最密集的 HTTP 边界）
10. `memory.ts` + `volume-memory.ts` + `prompt-store.ts`（记忆与提示词资产）
11. `admin/*` + `billing/*`（后台与钱）
12. `deploy/*` + `docs/deploy.md`（上线形态）
13. 前端 `App.tsx` + `lib/api.ts` + `Workbench.tsx`（契约与最复杂交互）

### 14.3 开放问题（需作者确认，不影响本文事实）

1. **生产状态**：是否已公网运行？`docs/manual-tasks.md` 20 项全未勾选，仓库内无部署/收款证据。
2. **canon 队列**：绕过 `MAX_CONCURRENT_JOBS` 是有意（建书要快）还是遗留？
3. **字数矛盾**：目标区间与 QC 硬门是已知取舍，还是待统一？
4. **后台部署**：`novel-regulation` 走子域还是同域？`ADMIN_ORIGIN` 与反向代理怎么配？
5. **后台改方案**：不设到期时间是否为"人工赠送永久有效"的有意设计？

### 14.4 未知项（仓库内无依据）

真实模型生成质量与单章耗时/token 成本、生产 QPS 与并发、微信商户/SMTP/Sentry 的真实配置状态、法务对 AI 标识文案的结论、真实用户规模与留存。