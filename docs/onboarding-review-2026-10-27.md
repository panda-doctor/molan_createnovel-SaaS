# 墨阑（novel-saas）架构评估与上手手册

> **后续更新（2026-10-29）**：管理后台（RBAC / 审计）、日志保留期、备份加密、书级策略等已合入；本文的「22 张表 / 379 例 / 55 端点 / 无后台」等口径已过期。当前基线见 [`engineering-baseline.md`](engineering-baseline.md)。

> 评估时间：2026-10-27　评估方式：静态阅读 + 本地实测（`npm test` 全绿、目录/依赖/配置交叉验证）
> 结论标注约定：**【证据】**＝有明确文件依据；**【推断】**＝由代码结构合理推导；**【未知】**＝仓库内无依据
> 本文件为新增评估文档，不影响现有代码与 `docs/` 原有文档。

---

## 一、项目一句话概括

**墨阑是一个面向个人网文作者的"长篇创作工作台"SaaS**：一句设定 → AI 生成可锁定的设定卡（canon）→ 按卷/章生成正文（用户自带 DeepSeek Key）→ 硬质量门 + LLM 审稿 + 最多 2 轮自动重写 → 三栏改稿台（版本 / diff / 回滚 / 选区重写）→ 导出 TXT/DOCX 投稿稿。

它解决的不是"一键成书"，而是**"可投稿的初稿 + 可控的改稿台"**；商业模式为订阅制（试用 / 创作者 ¥39 / 工作室 ¥199），平台不代付 token。
【证据】`README.md:1-9`、`package.json:6`、`apps/api/src/plans.ts:24-28`、`apps/api/src/billing/plans.ts:38-70`

---

## 二、业务与领域理解

### 2.1 业务领域 / 产品类型

| 维度 | 判断 | 依据 |
| --- | --- | --- |
| 领域 | AIGC 网文创作工具（垂直 SaaS），**不是**阅读平台/分发平台/投稿平台 | 全站无阅读器、无书城、无章节发布；导出即终点（`routes/books.ts:935-1002`） |
| 产品形态 | Web 应用（落地页 + 登录后工作台），单租户多用户 | `apps/web/src/App.tsx:49-86` 路由表 |
| 交付物 | TXT / DOCX 书稿（含 AI 生成声明） | `export/book-export.ts`、`export/docx.ts`、`ai-label.ts` |
| 成本模型 | BYO Key（用户自带 DeepSeek Key），服务端 AES-256-GCM 加密托管 | `routes/credentials.ts:19-38`、`crypto.ts:34-48` |
| 前身 | n8n 工作流 `novel-volume-prod.js` 的产品化 | `README.md:1-3,110-119` |

### 2.2 核心功能清单（按用户旅程）

| # | 功能 | 关键端点 | 证据 |
| --- | --- | --- | --- |
| 1 | 注册/登录/邮箱验证/找回密码/注销/数据导出 | `/api/auth/*`、`/api/me/*` | `routes/auth.ts`（15 个端点） |
| 2 | 建书向导（题材、平台、篇幅、文风、书级策略、幂等 clientToken） | `POST /api/books` | `routes/books.ts:131-210` |
| 3 | 设定卡生成（异步任务，可人工补齐半成品） | `POST /api/books/:id/plan`、`PATCH /:id/canon` | `canon.ts:131-255`、`routes/books.ts:580-683` |
| 4 | 卷蓝图生成与编辑（章号→本章任务） | `PATCH /:id/volumes/:volumeIndex` | `routes/books.ts:464-563`、`generation.ts:85-146` |
| 5 | 整卷 / 单章 / 下一章生成（异步任务 + SSE 进度） | `POST /:id/generate`、`/:id/generate-next`、`/chapters/:id/regenerate` | `generation.ts:152-203`、`routes/jobs.ts:64-94` |
| 6 | 质量门（字数/12 个 AI 套话词/禁意象/引号外"我"） | 生成内部 | `engine/qc.ts:55-92`、`engine/constants.ts:9-23` |
| 7 | LLM 审稿 + 判定 + ≤2 轮重写，仍不过 → `needs_review` | 生成内部 | `generation.ts:504-536`、`engine/review.ts` |
| 8 | 三栏改稿台（章节树 / 编辑器 / 审稿面板）+ 段选重写 | `POST /chapters/:id/rewrite` | `Workbench.tsx`、`routes/chapters.ts:344-397` |
| 9 | 版本链：保存即新版本、diff、回滚 | `/chapters/:id/versions*`、`/rollback` | `routes/chapters.ts:279-341` |
| 10 | 记忆系统：章摘要 / 卷概要 / 人物状态时间线 / stale 补偿 | 生成内部 + `GET /books/:id/memory` | `memory.ts`、`volume-memory.ts`、`routes/books.ts:831-866` |
| 11 | 文案指标（AI 词频、句长、对话占比等） | `GET /books/:id/metrics` | `engine/metrics.ts`、`routes/books.ts:811-825` |
| 12 | 导出 TXT / DOCX（含 AI 标识、并发与体量保护） | `GET /:id/export`、`POST /export-batch` | `routes/books.ts:873-1002` |
| 13 | 订阅支付（微信 Native）、对账、到期降级 | `/api/billing/*` | `billing/wechat.ts`、`billing/fulfillment.ts`、`billing/maintenance.ts` |
| 14 | 内容审核与 AI 生成标识（合规） | 全链路 | `moderation.ts`、`ai-label.ts` |
| 15 | 可观测性（JSON 日志 / Sentry / 健康检查 / 巡检脚本） | `/api/health` | `logger.ts`、`observability.ts`、`app.ts:48-80` |

**端点总数：55 个**（本地 `grep` 实测 55，与 `docs/plan.md:308-320` 一致）。

### 2.3 主要用户角色

| 角色 | 能力 | 依据 |
| --- | --- | --- |
| 个人网文作者（主力） | 1–3 本书、日更 4 章/本、按章改稿 | `plans.ts:24-28` |
| 工作室用户 | 6 本书、6 章/天/本、优先队列、批量导出 zip | `plans.ts:27`、`job-queue.ts:29-34`、`routes/books.ts:873-929` |
| 试用用户 | 14 天、1 本书、1 章/天、每卷 3 章、每章 1 次免费重生成 | `plans.ts:8,25`、`quotas.ts:72-82` |
| 平台运营/管理员 | **无后台 UI**：改 `users.plan` 走 SQL、提示词改段落走 CLI | `scripts/prompt.ts`、`docs/plan.md:998`【证据】 |

> 注意：**系统没有 admin 角色、没有管理后台、没有 RBAC**。这是有意取舍（单人/小团队运营），但意味着运营动作缺少审计与权限边界。

### 2.4 关键业务对象 / 领域模型

```
User 1─n Book 1─n Volume(蓝图) 1─n Chapter 1─n ChapterVersion
                  │                  └─n Feedback
                  ├─n Job（canon / volume / chapter）
                  ├─n GenerationLog（额度台账，兼作断点续跑依据）
                  ├─n VolumeSummary（卷级长跑记忆）
                  ├─n CharacterState（人物状态时间线）
User 1─1 ApiKey（密文）
User 1─n Order 1─n BillingEvent
User 1─n AuthToken / Notification / LlmCall / Event
全局：PromptSegment（提示词段版本）/ MailOutbox / ModerationLog / Lead
```

【证据】`apps/api/src/db.ts:21-359`（22 张表）、`prisma/schema.prisma`（13 个 model，仅设计参考）

三个值得注意的建模决策：

1. **半结构化数据用 JSON 列**：`books.canon_json`（世界观/角色/铁律/主线）、`volumes.chapter_plan`（`{"12":"本章任务"}`）、`qc_json/review_json/metrics_json`。查询从不依赖 JSON 内部字段，只整块读写 → 简单，但无法用 SQL 做跨书分析。
2. **幂等靠唯一约束而非事务锁**：`UNIQUE(book_id, chapter_index)` + `ON CONFLICT DO NOTHING`（`generation.ts:570-580`、`db.ts:103`）。
3. **额度台账兼作恢复日志**：`generation_logs.status='reserved'` 既是配额占位，也是进程重启后"还剩哪些章没跑"的唯一事实源（`generation.ts:641-683`）。

### 2.5 不确定的地方

| 事项 | 状态 | 说明 |
| --- | --- | --- |
| 是否已真实上线 | 【未知】 | `docs/manual-tasks.md` 显示微信商户/SMTP/Sentry/法务仍需人工完成；`deploy/data` 未见生产库 |
| 真实用户规模与并发 | 【未知】 | 代码按"单机、十级并发"设计（`docs/deploy.md:6-7`），无容量测试记录 |
| 旧 n8n 流水线是否仍需同步 | 【未知】 | README 称"仅保留为内部提示词实验台"，但仓库内没有 `../workflows/` 目录 |
| 商业化验证情况 | 【未知】 | 有完整价目表与支付，但 `docs/plan.md:966-972` 的人工任务台账全部未勾选 |

---

## 三、技术栈总览

| 层级 | 技术 / 框架 / 工具 | 版本 | 证据来源 | 用途 |
| --- | --- | --- | --- | --- |
| 语言 | TypeScript（ESM，`strict: true`） | 5.6.3 | `package.json:40`、`tsconfig.base.json` | 全栈统一语言 |
| 运行时 | Node.js | `>=22`（本机实测 v22.22.2；镜像 node:24-alpine） | `package.json:34-36`、`deploy/Dockerfile:1,18` | API / 脚本 / 构建 |
| 包管理 | npm workspaces | npm 10.9.7 | `package.json:7-10`、`package-lock.json` | 单仓三包（api/web/engine） |
| 前端框架 | React | 18.3.1 | `apps/web/package.json:17-18` | SPA |
| 路由 | react-router-dom | 7.18.4 | `apps/web/package.json:19`、`App.tsx` | 页面路由 + 懒加载 |
| UI / 样式 | Tailwind CSS + @tailwindcss/vite、lucide-react、clsx、tailwind-merge | 4.3.3 / 0.468 / 2.1 / 2.5 | `apps/web/package.json:14-15,24-29` | 设计系统与图标 |
| 图表 | recharts | 2.13.3 | `apps/web/package.json:20`、`MetricsPage.tsx` | 指标页（懒加载） |
| 状态管理 | React Context（仅 auth）+ 页面局部 state + localStorage 草稿 | — | `hooks/useAuth.tsx`、`lib/chapterDraft.ts` | **无** Redux/Zustand/React Query |
| 构建 | Vite | 8.3.5 | `apps/web/vite.config.ts` | dev server + 打包（Rolldown 内核） |
| 后端框架 | Express | 4.21.2 | `apps/api/package.json:17` | REST API |
| 参数校验 | zod | 3.24.1 | `apps/api/package.json:20` | 所有写接口入参校验 |
| 数据库 | SQLite（`node:sqlite` 的 `DatabaseSync`，WAL） | Node 内置 | `db.ts:1-19` | 开发 + 生产同款，单文件 |
| ORM | **无**（裸 SQL + `one/many/exec` 封装）；Prisma **未安装**，schema 仅设计参考 | — | `db.ts:603-636`、`grep prisma` 无依赖 | 数据访问 |
| 缓存 | **无**（仅进程内 60s 提示词缓存） | — | `prompt-store.ts:100-107` | — |
| 消息队列 | **无**；进程内数组队列 + 并发上限 + 方案优先级 | — | `job-queue.ts:25-73` | 生成任务调度 |
| 实时进度 | SSE（EventEmitter）+ 前端 3s 轮询兜底 | — | `routes/jobs.ts:64-94`、`useJobStream.ts:11-70` | 生成进度 |
| 认证 | scrypt 密码哈希 + HMAC-SHA256 签名 Cookie（`molan_sid`，14 天，httpOnly/SameSite=Lax/生产 Secure） | — | `crypto.ts:13-25,59-79`、`routes/auth.ts:98-100` | 会话 |
| 凭据加密 | AES-256-GCM 信封加密（`iv.tag.ciphertext` base64） | — | `crypto.ts:34-48` | 用户 DeepSeek Key、提示词段 |
| LLM | DeepSeek Chat Completions（`/chat/completions`，JSON mode） | `deepseek-chat` | `llm.ts:42-106`、`config.ts:35` | 生成/审稿/摘要 |
| 内容审核 | 关键词兜底 + 阿里云内容安全适配器（可关） | — | `moderation.ts`、`moderation/aliyun.ts` | 四类场景过审 |
| 邮件 | nodemailer（console / smtp / memory）+ outbox 重试 | 10.2.1 | `mailer.ts`、`mail-outbox.ts`、`mail-worker.ts` | 验证/重置/完成/收据 |
| 文档导出 | docx（OOXML）+ 自写最小 ZIP 写入器 | 9.14.0 | `export/docx.ts`、`export/zip.ts` | TXT / DOCX / 批量 zip |
| 测试 | Vitest（node 环境） | 5.0.5 | `vitest.config.ts`、`package.json:41` | 单测 + 集成测试 |
| 浏览器自动化 | Playwright（脚本用，不在 CI） | 1.64.1 | `package.json:39`、`scripts/shots.mjs` | 截图/视觉回归 |
| 日志 | 自写 JSON Lines logger + 字段脱敏 | — | `logger.ts` | 结构化日志 |
| 监控 / 追踪 | Sentry（@sentry/node、@sentry/react，PII 剥离）+ `X-Request-Id` | 11.9.0 | `observability.ts`、`http.ts:25-48` | 错误与请求追踪 |
| 容器化 | Docker 多阶段（build → prune → runtime）+ Docker Compose（api + caddy） | node:24-alpine / caddy:2-alpine | `deploy/Dockerfile`、`docker-compose.yml` | 单机部署 |
| 反向代理 / HTTPS | Caddy（自动证书 + HSTS 等安全头） | 2-alpine | `deploy/Caddyfile` | 80/443 → api:8787 |
| CI/CD | GitHub Actions（audit → typecheck → test → 黄金集 → build）；部署**手动** | — | `.github/workflows/ci.yml` | 质量门 |
| 代码质量 | `tsc --noEmit` 三 workspace；**无 ESLint / Prettier / lint 脚本** | — | `package.json:16`；根目录无配置文件 | 静态检查 |

> 结论：这是一套**刻意做减法的技术栈**——不用 Next.js、不用 NestJS、不用 ORM、不用 Redis、不用消息队列、不用状态管理库。取舍在 `README.md:122-129` 有明确记录，属于有意选择而非能力缺失。

---

## 四、目录结构与模块划分

```
novel-saas/
├── apps/
│   ├── api/                  # 后端：Express + SQLite + 生成编排 + 支付 + 导出
│   │   ├── src/routes/       # 7 个路由模块（55 端点）
│   │   ├── src/billing/      # 价目表 / 微信 v3 / 履约 / 定时维护
│   │   ├── src/moderation/   # 审核类型 + 阿里云适配器 + 关键词
│   │   ├── src/export/       # TXT/DOCX 渲染 + 自写 ZIP
│   │   ├── src/data/         # DataStore 异步抽象（仅 auth/leads 已迁移）
│   │   └── src/*.ts          # 生成、canon、记忆、队列、额度、加密、日志…
│   └── web/                  # 前端：React SPA
│       ├── src/pages/        # 15 个页面（Landing/Bookshelf/NewBook/Workbench…）
│       ├── src/components/   # marketing / workbench / billing / ui / book
│       ├── src/hooks/        # useAuth / useJobStream / useUnsavedGuard
│       └── src/lib/          # api.ts（单文件 API 层）/ types / 纯函数工具
├── packages/engine/          # 核心资产：纯函数（提示词/QC/审稿/指标/文风/取向）
│   ├── src/                  # 无 I/O、无依赖，可被单测与黄金集锁定
│   └── evals/                # 真实章节夹具 + 回归脚本
├── prisma/schema.prisma      # Postgres 设计参考（未安装 Prisma，运行时不使用）
├── deploy/                   # Dockerfile + docker-compose + Caddyfile
├── docs/                     # 8 篇运维/合规/迁移文档（2602 行）
├── scripts/                  # 备份/校验/巡检/对账/冒烟/截图/提示词 CLI
├── .github/workflows/ci.yml  # CI
├── .data/                    # 【运行时】SQLite 主库 + 备份（git 忽略，勿删）
└── node_modules / dist / *.log  # 生成物
```

### 4.1 目录职责与阅读优先级

| 目录 | 职责 | 是否核心 | 是否可忽略 |
| --- | --- | --- | --- |
| `packages/engine/src` | 提示词构建、QC 硬门、审稿解析与判定、文风/取向/群像、指标 | ★★★ 核心资产 | 否 |
| `apps/api/src/{generation,canon,memory,volume-memory}.ts` | 创作编排与记忆 | ★★★ | 否 |
| `apps/api/src/routes` | HTTP 边界（含业务规则，如配额/权限/幂等） | ★★★ | 否 |
| `apps/web/src/pages` + `components/workbench` | 主交互 | ★★★ | 否 |
| `apps/api/src/{billing,moderation,export}` | 商业化、合规、交付 | ★★ | 否 |
| `apps/api/src/data` | Postgres 迁移预留层 | ★（仅 auth/leads 使用） | 可后读 |
| `prisma/` | 设计参考，**与运行时已漂移** | ★ | 可后读（但需修） |
| `deploy/`、`.github/`、`scripts/` | 基础设施 | ★★（上线前必读） | 否 |
| `docs/` | 决策记录与 runbook | ★★（高价值但冗长） | 择读 |
| `node_modules`、`apps/web/dist`、`.data`、`*.log`、`package-lock.before-upgrade.json` | 生成物/运行数据 | — | 是（`.data` 勿删） |

### 4.2 核心业务代码集中在 5 个文件

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| `apps/api/src/routes/books.ts` | 1002 | 建书/设定卡/生成/导出，路由层最厚 |
| `apps/web/src/pages/NewBook.tsx` | 1050 | 建书向导（三步 + 本地草稿） |
| `apps/web/src/pages/BookDetailPage.tsx` | 993 | 书籍详情/卷蓝图/章节列表 |
| `apps/web/src/pages/Workbench.tsx` | 770 | 三栏改稿台 |
| `apps/api/src/generation.ts` | 684 | 生成编排（含队列入口、恢复） |
| `apps/api/src/db.ts` | 656 | 22 张表 DDL + 轻量迁移 + SQL 封装 |

---

## 五、系统架构与运行机制

### 5.1 整体架构类型

**前后端分离的模块化单体（modular monolith），单进程、单实例、单写数据库。**

```
浏览器（React 18 SPA）
   │  /api  （dev: Vite proxy → :8787；prod: 同域，Express 直接托管 dist）
   ▼
Caddy（生产：自动 HTTPS / 安全头）
   ▼
Express API（app.ts，单进程）
   ├── 中间件：requestId → CORS → JSON(rawBody) → cookie → 路由 → requireAuth
   ├── 路由层：auth / me / credentials / books / chapters / jobs / billing / leads
   ├── 领域层：generation / canon / memory / volume-memory / quotas / plans / prompt-store
   ├── 基础设施：db(SQLite) / llm(DeepSeek) / mail / moderation / billing / export / observability
   └── 进程内设施：job-queue（并发上限）、rate-limit（内存桶）、jobEvents（SSE）
   ▼
SQLite 单文件（WAL）  ←→  DeepSeek API（用户自带 Key；无 Key 走 mock）
```

【证据】`README.md:63-78`、`app.ts:28-96`、`vite.config.ts:6-17`、`deploy/docker-compose.yml`

**关键架构特征：**

| 特征 | 实现 | 影响 |
| --- | --- | --- |
| 单进程 | 队列、SSE 事件、限流桶、导出计数全在内存 | **不可水平扩容**；重启即断 SSE |
| 单写库 | SQLite WAL + `busy_timeout=5000` | 只允许 1 个 API 实例（compose 注释明确禁止 replicas） |
| 同域托管 | `existsSync(webDist)` 时 Express 托管 SPA 并做 history fallback | 生产零 CORS/证书成本；本地若存在旧 `dist`，:8787 会返回旧前端 |
| 装配与启动分离 | `createApp()` 不监听端口 | 集成测试可在随机端口起真实实例（`app.integration.test.ts:16-22`） |

### 5.2 请求从入口到核心逻辑的链路

以「保存一章正文」为例：

```
PATCH /api/chapters/:id
 → app.ts: requestLogger → cors → express.json → cookieParser
 → chaptersRouter.use(requireAuth)            // auth.ts:37-45，校验 HMAC Cookie + 查 users
 → ownChapter(userId, chapterId)              // JOIN books 做所有权校验（防越权）
 → zod 校验 { content, note?, updatedAt? }
 → assertContentAllowed(scene='rewrite_output')   // 内容审核，block → 422
 → runQc(content) + analyzeProse(content)     // engine 纯函数
 → UPDATE ... WHERE id=? AND updated_at=?     // 乐观锁；0 行 → 409 conflict
 → addVersion(source='human')                 // 版本链追加
 → scheduleSummaryRefresh()                   // setImmediate 异步重算摘要
 → logEvent('chapter_saved')
 → 200 { wordCount, qc, metrics, updatedAt, summaryStale }
```

【证据】`routes/chapters.ts:81-139`

### 5.3 模块依赖关系

```
routes/* ──► generation ──► engine（纯函数）
   │            │  ├─► llm ──► DeepSeek
   │            │  ├─► db
   │            │  ├─► quotas ──► plans
   │            │  ├─► memory / volume-memory
   │            │  ├─► moderation
   │            │  ├─► prompt-store ──► crypto
   │            │  └─► job-queue
   ├─► canon ──► generation（failJob/updateJob）、llm、prompt-store
   ├─► billing ──► wechat / fulfillment ──► db(transaction) / mail-outbox
   └─► export ──► ai-label / docx / zip
```

值得注意的两点：

1. `generation.ts` 是**事实上的应用服务层**：路由只做参数与权限，编排、幂等、记忆、额度、通知全在这里。
2. `canon.ts` 与 `generation.ts` 存在反向依赖（canon 调用 generation 的 `failJob/updateJob`），靠 `api-key.ts` 单独拆文件来打破 Key 读取的循环（`api-key.ts:5-9` 注释说明）。

### 5.4 数据流

**A. 同步读路径（以书籍详情为例）**

`GET /api/books/:id` → `ownBook` → 4 次查询（chapters / volumes / progress / quota）→ 组装 `canon + canonDraft + canonJob + volumes + chapters + aiDisclosure + quota`。
【证据】`routes/books.ts:212-301`

**B. 异步生成路径（核心）**

```
POST /books/:id/generate { volumeIndex }
 → 校验 canon 存在、试用未过期、方案非 trial、卷号合法
 → 计算 pending = 本卷未生成章号
 → quota.remaining 截断 granted
 → enqueueVolume()
      ├─ 已有同卷活跃任务 → 直接复用 jobId（幂等）
      ├─ INSERT jobs(status='queued')
      ├─ reserveNew() 写 generation_logs(status='reserved')  ← 额度占位
      └─ enqueueJob(jobId, planRank, runVolumeJob)
 → 202 { jobId, plannedChapters, truncated, remainingToday }

调度器 dispatch()：按 priority 降序 + seq 升序，running < MAX_CONCURRENT_JOBS(默认2)
 → runVolumeJob:
      ensureVolume() → 无蓝图则 LLM 生成 chapter_plan 并写回
      for chapter of chapters:
          produceChapter():
             refreshStaleWindow()            // 近 3 章 stale 摘要补偿
             buildChapterPrompt()            // canon + 群像 + 近 N 章摘要 + 卷概要 + 人物状态 + 细纲 + 红线
             callLlm(正文, 8192 tokens)      // 无 Key → mock 演示稿
             runQc()                         // 硬门
             loop ≤3: buildReviewPrompt → parseReview → decide()
                      不过 → buildRewritePrompt（最多 2 轮）
             assertContentAllowed(chapter_output)
             buildSummaryPrompt → 摘要 + 标题
          INSERT chapters ... ON CONFLICT DO NOTHING   // 幂等
          INSERT chapter_versions v1（仅首次）
          markChapterLog(done/failed)
          updateJob() → jobEvents.emit('job:<id>') → SSE 推送
      整卷收尾：compressVolume()（卷概要 + 人物状态，失败不阻断）
                INSERT notifications + enqueueJobDoneMail
```

【证据】`routes/books.ts:686-755`、`generation.ts:152-322,427-595`、`job-queue.ts:55-73`、`quotas.ts:54-60`

**C. 支付路径**

```
POST /api/billing/orders { plan, months }
 → quote() 服务端价目表定价 → 取消该用户旧 created 单 → INSERT orders
 → createNativeOrder() 微信 v3（RSA-SHA256 签名）→ 返回 codeUrl（二维码）
 → 前端轮询 GET /orders/:id

微信回调 POST /api/billing/wechat/notify（在 requireAuth 之前）
 → 原始 body 验签（平台公钥 + 5 分钟时间戳容差）
 → AES-256-GCM 解密 resource
 → 查 out_trade_no → fulfillOrder()
      transaction(BEGIN IMMEDIATE)
      UPDATE orders SET status='paid' WHERE status='created'   // 条件更新=幂等闸门
      UPDATE users SET plan, plan_expires_at=extendExpiry(...)
      INSERT billing_events + 收据邮件入 outbox
 → 返回 { code: 'SUCCESS' }（失败返回 400 让微信重试）
```

【证据】`billing/wechat.ts:96-130`、`routes/billing.ts:42-114`、`billing/fulfillment.ts:60-95`

**D. 记忆数据流（产品的技术护城河）**

| 层 | 载体 | 注入 |
| --- | --- | --- |
| L1 全局设定 | `books.canon_json` | `canonSlim()` 压缩 + `pickCast()` 按定位选 2–6 人 + 红线 + 金手指账本 |
| L2 卷蓝图 | `volumes.chapter_plan` | 当前章任务 |
| L3 近程记忆 | `chapters.summary` | 最近 N 章（默认 3，可配 0–10） |
| L4 长程记忆 | `volume_summaries` + `character_states` | 最近 5 卷概要（≤2000 字）+ 人物差异状态（≤800 字） |
| 一致性 | `chapters.summary_stale` + `memory_json` | 改稿/回滚置 stale → 异步重算 → 生成前补偿；`memory_json` 记录本章注入了什么 |

【证据】`generation.ts:427-562`、`memory.ts`、`volume-memory.ts`、`db.ts:182-203`

### 5.5 前端结构

| 维度 | 实现 |
| --- | --- |
| 页面路由 | `/`（落地页）、`/login`、`/register`、`/forgot-password`、`/reset-password`、`/verify-email`、`/terms|privacy|content-policy`、`/app`（受保护壳）→ 书架 / 建书 / 书籍详情 / 指标 / 记忆 / 工作台 / 设置 / 合规 |
| 懒加载 | NewBook / BookDetail / Workbench / Metrics / Memory 五个重页面 `lazy()` |
| API 层 | **单文件** `lib/api.ts`，统一 `request()`（20s 超时、`ApiError(status, message, code, fields)`、网络错误归一为 status=0） |
| 状态管理 | 仅 `AuthProvider`（Context）；其余为页面局部 state；无全局缓存/无请求去重 |
| 实时 | `useJobStream(jobId)`：EventSource → 失败转 3s 轮询 |
| 编辑保护 | `useUnsavedGuard`（离开确认）+ `chapterDraft`（localStorage 500ms 防抖，24h TTL，按 `baseUpdatedAt` 判断能否自动恢复） |

【证据】`App.tsx:17-86`、`lib/api.ts:33-65`、`useJobStream.ts`、`Workbench.tsx:1-80`、`useUnsavedGuard.ts`

---

## 六、启动、构建、测试与部署

### 6.1 本地开发（已实测可用）

```bash
cd novel-saas
npm install                 # Node ≥ 22；本机 v22.22.2 / npm 10.9.7
npm run seed                # 幂等：demo 账号 + 一本 5 章样书
npm run dev                 # concurrently：API :8787 + Web :5173
```

- 打开 http://localhost:5173 ，账号 **demo@molan.app / demo1234**（`seed.ts:12`、`README.md:20`、`scripts/smoke.mjs:29` 三处一致，已核对）。
- 未绑定 Key 自动进入**演示模式**（固定演示稿，UI 明示）；绑定路径：设置 → DeepSeek API Key → 测试连接。
- 支付本地联调：`PAYMENT_MOCK=1 npm run dev`（生产强制关闭，`config.ts:58`）。

**必需环境变量**（`.env.example`，均有开发默认值）：

| 变量 | 必需性 | 说明 |
| --- | --- | --- |
| `SESSION_SECRET` | 生产必需 | Cookie HMAC 签名；生产 <32 字符或默认值 → 拒绝启动 |
| `MASTER_KEY` | 生产必需 | 用户 Key / 提示词段的 AES-256-GCM 主密钥；**轮换即无法解密历史数据** |
| `DATABASE_PATH` | 可选 | 默认 `<repo>/.data/novel.db` |
| `DEEPSEEK_BASE_URL` | 可选 | 默认 `https://api.deepseek.com` |
| `MODERATION_PROVIDER` | 可选 | `keyword`（默认）/ `aliyun` / `off` |
| `MAIL_TRANSPORT` | 可选 | `console`（默认）/ `smtp` / `memory` |
| `SENTRY_DSN` | 可选 | 留空全 no-op |
| `WECHAT_*` | 可选 | 未配置齐时下单 503，可后台手动开通 |
| `MAX_CONCURRENT_JOBS` | 可选 | 默认 2（1–8） |
| `CANON_ASYNC` | 可选 | 默认 1；设 0 回退同步生成 |

**外部依赖**：Node ≥22；DeepSeek Key（可选，无则 mock）；SMTP（可选）；微信商户（可选）；Docker（部署时）。

### 6.2 构建

```bash
npm run build        # 只构建 Web（tsc --noEmit && vite build）→ apps/web/dist
npm run typecheck    # engine → api → web 三包全量类型检查
```

> **API 没有构建步骤**：生产直接 `tsx src/index.ts` 运行 TS 源码，`@novel/engine` 的入口也是 TS 源码。因此 `tsx` 被放进 `@novel/api` 的 `dependencies`（`docs/plan.md:16-20`）。这是有意的取舍，代价是启动稍慢、镜像需保留 tsx。

### 6.3 测试

```bash
npm test                                  # Vitest：48 文件 / 379 例
npm run smoke                             # 端到端冒烟（需 API 已启动 + demo 账号）
npx tsx packages/engine/evals/run-eval.ts # 黄金集回归（QC 分析器与真实章节夹具）
npm run audit                             # 依赖审计（high/critical 失败）
```

**实测结果（2026-10-27 本机）**：`Test Files 48 passed (48)`、`Tests 379 passed (379)`、耗时 11.85s。
测试组织方式值得肯定：集成测试用**真实 Express 实例 + 临时 SQLite 库**（`mkdtempSync`，`app.integration.test.ts:16-22`），无外部网络、无 token 费用。

### 6.4 部署

```bash
cp .env.example .env                     # 填 SESSION_SECRET / MASTER_KEY / WEB_ORIGIN
vi deploy/Caddyfile                      # 替换 molan.example.com
docker compose -f deploy/docker-compose.yml up -d --build
curl -fsS https://<域名>/api/health
```

- 形态：`api`（127.0.0.1:8787，仅回环）+ `caddy`（80/443，自动 HTTPS）。
- 数据：`./data:/app/.data` 卷挂载；**不挂卷 = 重建容器丢库**。
- 备份：`npm run db:backup`（`VACUUM INTO` 在线快照，默认保留 14 份）、`db:verify`、`db:restore`。
- 巡检：`npm run db:metrics`（库大小/WAL/备份年龄/写锁 p95/任务积压）、`npm run billing:reconcile`（差异退出码 1）。
- CI：push/PR 跑 audit → typecheck → test → 黄金集 → build；**deploy job 只打印命令，不自动部署**。

### 6.5 常见启动失败原因与排查

| 现象 | 原因 | 排查 |
| --- | --- | --- |
| `node:sqlite` 相关报错 / 启动即崩 | Node < 22 或用了不支持的内置模块 | `node -v` ≥ 22；Docker 用 node:24-alpine |
| 生产启动即退出并打印「配置不安全」 | `SESSION_SECRET`/`MASTER_KEY` 仍是默认值或 <32 字符 | `config.ts:65-85`，注入真实随机值 |
| 已绑定 Key 但生成报「密钥无法解密」 | `MASTER_KEY` 变更 / 多环境不一致 | 恢复原 MASTER_KEY，或让用户重新绑定 |
| 端口占用 | 8787/5173 被占 | `dev` 用 concurrently 同时起两个，先释放端口 |
| 页面 404 / 前端是旧版本 | `apps/web/dist` 存在时 API 会托管它 | 删 `dist` 或重新 `npm run build` |
| 数据「消失」 | 容器未挂 `./data`，或 `DATABASE_PATH` 指到别处 | 检查 compose volume 与 `config.dbPath` |
| 注册成功但收不到邮件 | `MAIL_TRANSPORT=console`（默认） | 看容器日志；生产切 `smtp` |
| 下单返回 503 | 微信参数未配齐 | `GET /api/billing/plans` 看 `wechatConfigured` |
| Windows 上 `npm ci` 失败并破坏 node_modules | 文件锁（项目自己踩过） | 在干净副本里装，勿对运行中的工作树执行 |

【证据】`docs/deploy.md`、`docs/plan.md:35`（一次真实失误记录）

**需验证（仓库内无法证实）**：
- Docker 镜像实际构建与启动（`docs/plan.md:27` 明说"本机没有 docker 命令，未验证"）→ **上线前必须在部署机跑通**。
- 真实 DeepSeek Key 下的生成质量与耗时（现有测试全为 mock）。
- 微信真实小额支付与回调（`docs/plan.md:966-972` 台账未勾选）。

---

## 七、核心入口与关键文件（建议阅读顺序）

| 顺序 | 文件路径 | 作用 | 为什么先读 |
| --- | --- | --- | --- |
| 1 | `README.md` | 定位、架构图、验收标准、取舍 | 10 分钟建立全局心智模型；注意测试数量已过期（写 157，实际 379） |
| 2 | `package.json` | workspaces、脚本、Node 版本 | 搞清"怎么跑"和三个包的关系 |
| 3 | `apps/api/src/index.ts` | 进程启动顺序 | 5 个后台循环（任务恢复/草稿清理/邮件/支付/SQLite 维护）都在这里 |
| 4 | `apps/api/src/config.ts` | 全部环境变量 + 生产密钥守卫 | 所有部署问题的第一现场 |
| 5 | `apps/api/src/app.ts` | 中间件顺序、路由挂载、SPA 托管、错误处理 | 请求链路的唯一入口 |
| 6 | `apps/api/src/db.ts` | 22 张表 DDL + 轻量迁移 + SQL 封装 | 数据模型的事实源（**不是** prisma） |
| 7 | `apps/api/src/routes/books.ts` | 建书/设定卡/生成/导出 | 业务规则最密集（配额、幂等、试用、审核） |
| 8 | `apps/api/src/generation.ts` | 生成编排、幂等落库、恢复 | 系统的"心脏"，684 行读完即懂产品 |
| 9 | `packages/engine/src/prompts.ts` | 7 个提示词构建器 | 产品质量的核心；配合 golden fixtures 读 |
| 10 | `packages/engine/src/qc.ts` + `constants.ts` | 硬质量门与判定常量 | 理解"什么算不合格"的唯一标准 |
| 11 | `packages/engine/src/review.ts` | 审稿解析、P0 判定、`decide()` | 决定重写/降级的关键逻辑 |
| 12 | `apps/api/src/canon.ts` | 设定卡异步任务 + 结构校验 + 半成品抢救 | 建书链路必经 |
| 13 | `apps/api/src/job-queue.ts` + `quotas.ts` + `plans.ts` | 并发/优先级/额度/试用 | 商业化与稳定性的交汇点 |
| 14 | `apps/api/src/routes/chapters.ts` | 改稿、版本、回滚、乐观锁、摘要 | 用户日常操作最频繁的接口 |
| 15 | `apps/api/src/prompt-store.ts` + `crypto.ts` | 提示词版本化与加密 | 安全设计最精巧的部分（8 条不变量） |
| 16 | `apps/api/src/billing/*` | 微信支付、履约幂等、对账 | 涉及钱，必须逐行读 |
| 17 | `apps/web/src/App.tsx` + `lib/api.ts` | 前端路由与 API 契约 | 前后端对齐的桥梁 |
| 18 | `apps/web/src/pages/Workbench.tsx` | 三栏改稿台 | 最复杂的交互（草稿/冲突/SSE/选区重写） |
| 19 | `deploy/Dockerfile` + `docker-compose.yml` + `Caddyfile` | 部署形态 | 上线前必读 |
| 20 | `docs/plan.md`（择读）+ `docs/deploy.md` | 决策记录与 runbook | 解释"为什么这样做"，但 1038 行不宜通读 |

---

## 八、关键业务流程追踪

### 流程 1：建书 → 设定卡（canon）

| 环节 | 位置 | 说明 |
| --- | --- | --- |
| 入口 | `POST /api/books` | zod 校验（标题/题材/平台/篇幅/文风/策略/clientToken） |
| 路由 | `routes/books.ts:131-210` | 内容审核 → clientToken 幂等查询 → 试用拦截 → 方案书数上限 → INSERT（status='planning'） |
| 幂等 | 唯一索引 `(user_id, client_token) WHERE client_token IS NOT NULL` | 并发重复提交由 DB 兜底，捕获后返回已存在的书 |
| 触发设定卡 | `POST /api/books/:id/plan` | 默认异步：`enqueueCanon()` → 202 `{jobId, reused}` |
| 服务层 | `canon.ts:131-255` | 活跃任务复用 → INSERT jobs(type='canon') → `setImmediate(runCanonJob)` |
| 外部依赖 | `callLlm`（DeepSeek，JSON mode，8192 tokens，180s 超时） | 无 Key → `mockCanon()` 演示稿 |
| 校验 | `validateCanon()` | 必须有 worldview / main_line；主角团 ≥2；铁律 ≥3 |
| 失败处理 | `salvageCanonDraft()` | 结构不合格也保留半成品到 `canon_draft_json`，供人工补齐后 `PATCH /canon` |
| 数据层 | UPDATE books SET canon_json, volumes_json, status='ready' | 同时写入占位卷结构 |
| 返回 | 202 + SSE 进度；前端刷新后靠 `canonJob` 恢复状态 | `routes/books.ts:251` |

**涉及文件**：`routes/books.ts`、`canon.ts`、`llm.ts`、`mock.ts`、`engine/prompts.ts`、`engine/orientation.ts`、`routes/jobs.ts`

### 流程 2：整卷生成 → 单章生产（最核心）

| 环节 | 位置 | 说明 |
| --- | --- | --- |
| 入口 | `POST /api/books/:id/generate` | 校验 canon / 试用 / 方案 / 卷号；计算 pending 与 quota 截断 |
| 路由 | `routes/books.ts:686-755` | 返回 202 + `{jobId, plannedChapters, truncated, remainingToday}` |
| 服务层 | `generation.ts:152-171`（入队）、`241-322`（卷任务） | 去重：同卷同类型只允许一个活跃任务 |
| 调度 | `job-queue.ts:55-73` | 全局并发 ≤2，按方案优先级（studio > creator > trial），同优先级 FIFO |
| 蓝图 | `ensureVolume()` | 无 `chapter_plan` 时调 LLM 生成，逐章兜底，写回 `volumes` |
| 单章 | `produceChapter()` | 记忆装配 → 正文 → QC → 审稿 → ≤2 轮重写 → 审核 → 摘要 |
| 数据层 | `INSERT chapters ... ON CONFLICT (book_id, chapter_index) DO NOTHING` | 幂等的核心；重复触发 0 新增 |
| 版本 | `chapter_versions` v1（仅首次） | 重跑命中冲突时不破坏既有版本链 |
| 额度 | `reserveNew` → `markChapterLog(done/failed)` → `markJobLogs` | 失败释放额度；重启后按 reserved 续跑 |
| 进度 | `updateJob()` → `jobEvents.emit` → SSE | 15s 心跳；前端断线转 3s 轮询 |
| 收尾 | `compressVolume()` → `notifications` → `mail_outbox` | 卷概要失败不影响本卷成功；任务完成邮件尊重用户开关 |
| 返回 | SSE 终态 `succeeded/failed` + `failures[]` 明细 | 前端可指出"第 N 章为什么失败" |

**涉及文件**：`routes/books.ts`、`generation.ts`、`job-queue.ts`、`quotas.ts`、`memory.ts`、`volume-memory.ts`、`prompt-store.ts`、`engine/*`、`routes/jobs.ts`

### 流程 3：人工改稿 → 版本 → 记忆刷新 → 导出

| 环节 | 位置 | 说明 |
| --- | --- | --- |
| 入口 | `PATCH /api/chapters/:id` | `{content, note?, updatedAt?}` |
| 路由 | `routes/chapters.ts:81-139` | 所有权校验 → 审核 → QC/指标 → **乐观锁更新**（0 行 → 409）→ 追加版本 → 异步摘要 |
| 并发保护 | `WHERE id=? AND updated_at=?` | 多窗口编辑不互相覆盖；前端 409 时提示载入最新 |
| 记忆一致性 | `summary_stale=1` → `scheduleSummaryRefresh()` | 后台重算用 `updated_at` 条件更新，**不会覆盖作者手改的摘要** |
| 回滚 | `POST /chapters/:id/rollback` | 取历史版本 → 覆盖正文 → 追加 `source='rollback'` 版本 → 同样置 stale |
| 导出 | `GET /books/:id/export?format=txt|docx` | 首次导出写 `exported_at`（免费版据此关闭重生成） |
| 合规 | `buildAiDisclosure()` | TXT 文首/文末声明 + DOCX 元数据 + 响应头 `X-AIGC-*` |
| 保护 | 300 万字上限；DOCX 全局并发 2、单用户 1；批量导出仅工作室（≤10 本） | 防内存打满 |

**涉及文件**：`routes/chapters.ts`、`memory.ts`、`export/book-export.ts`、`export/docx.ts`、`export/zip.ts`、`ai-label.ts`

---

## 九、风险、坏味道与未知点

### 9.1 架构与技术债（按影响排序）

| # | 风险 | 证据 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| R1 | **单进程设施遍布**：内存队列、EventEmitter SSE、限流桶、DOCX 并发计数、canon 的 `setImmediate` | `job-queue.ts:25-27`、`routes/jobs.ts:87`、`rate-limit.ts:8`、`routes/books.ts:932-933` | 无法多实例；SSE 只连得到跑任务的那台；重启丢连接 | 明确写死"单实例"约束（compose 已写）；扩容前外置队列/Redis/SSE |
| R2 | **canon 任务绕过调度器**：`enqueueCanon` 直接 `setImmediate`，不受 `MAX_CONCURRENT_JOBS` 与优先级约束 | `canon.ts:154-159` vs `job-queue.ts:48-53` | 多用户同时建书可瞬时打满 DeepSeek 限流；与"全局并发上限"承诺不一致 | 改成 `enqueueJob()`，并补 canon 的 generation_logs 以便重启续跑 |
| R3 | **Prisma schema 已漂移**：13 个 model vs 运行时 22 张表；缺 `generation_logs`/`orders`/`billing_events`/`mail_outbox`/`moderation_logs`/`prompt_segments`/`volume_summaries`/`character_states`/`prompt_eval_runs`，以及 `chapter_index`/`error_code`/`failures`/`ai_*` 等列；且 **Prisma 未安装**，CI 不校验 | `prisma/schema.prisma` vs `db.ts:21-359`；`grep prisma` 无依赖 | README 声称"与 SQLite 表结构一致"不成立；未来迁移会踩空 | 要么删掉 schema 只留文档，要么接 `prisma validate` 并同步；不要让它继续漂 |
| R4 | **两套数据访问并存**：`db.ts` 同步 `one/many/exec` 与 `data/` 异步 `store`；仅 auth/leads 走新层 | `docs/postgres-migration.md:6-14`、`routes/auth.ts:4` | 认知负担；迁移需改所有调用方；新人易混用 | 定一条规则（新代码只用 store），并把 `logEvent` 一并迁移 |
| R5 | **路由层过厚 + 裸 SQL 散落**：`books.ts` 1002 行、`routes/chapters.ts` 459 行；SQL 与业务规则混写 | 文件行数；`routes/books.ts` 内 20+ 处 SQL | 复用难、测试只能走 HTTP；改一处易漏另一处 | 抽 `services/`（book/canon/export），路由只做校验与映射 |
| R6 | **重启语义不一致**：卷/章任务可从 `generation_logs` 续跑，canon 任务没有 reserved 记录 → 一律判 `interrupted` | `generation.ts:649-665`、`canon.ts:139-145` | 建书高峰重启 → 一批设定卡白跑（用户需重触发） | canon 也写一条 generation_logs，或单独恢复表 |
| R7 | **并发入队可能 500**：`enqueueVolume` 先查活跃任务再 INSERT，唯一索引兜底但未捕获异常 | `generation.ts:155-166`、`db.ts:575-584` | 双击/重试可能返回 500 而非复用 jobId | 捕获约束错误并回查活跃任务（canon 已这么做，可对齐） |
| R8 | **N+1 查询**：书架列表每本书调一次 `progressOf()` | `routes/books.ts:110-129` | 书多时接口变慢（当前 ≤6 本，可接受） | 改一条 GROUP BY 聚合 |
| R9 | **前端无数据层**：无缓存/去重/失效策略，页面切换重复拉取 | `lib/api.ts`、各页面 `useEffect` | 体验与流量；后续加功能会重复造轮子 | 视规模引入 TanStack Query，或至少抽 `useResource` |
| R10 | **无 Lint/格式化**：只有 `tsc` | 根目录无 eslint/prettier 配置 | 风格漂移、常见错误（未用变量、hooks 依赖）靠人眼 | 加 ESLint（含 react-hooks）+ Prettier，CI 增 `lint` |
| R11 | **文档漂移**：README 写"测试 157 例"（实际 379）；README 称 prisma 与 SQLite 一致（不成立）；`docs/plan.md` 有两个 `0.8` 标题 | `README.md:28,103`、`docs/plan.md:156,160` | 误导新人，降低文档可信度 | 把"测试数量"改为命令输出或删掉数字；修标题 |
| R12 | **超大页面组件**：NewBook 1050 行、BookDetail 993 行、Workbench 770 行 | 行数 | 改动风险高、review 困难 | 按步骤/面板拆子组件与 hooks |

### 9.2 安全风险

| # | 风险 | 证据 | 评价 / 建议 |
| --- | --- | --- | --- |
| S1 | **默认密钥回退**：`SESSION_SECRET`/`MASTER_KEY` 有内置默认值；生产守卫只在 `NODE_ENV === 'production'` 精确匹配时生效 | `config.ts:6-14,65-85` | 设计正确但脆弱：环境变量拼错（`prod`）即静默降级为"人人可伪造会话"。建议启动时打印 `NODE_ENV` 并在任何非 `development/test` 值下都要求真实密钥 |
| S2 | **MASTER_KEY 熵不足**：非 64 位 hex 时用 `sha256(任意字符串)` 派生 | `crypto.ts:27-31` | 允许弱口令当主密钥。建议生产强制 64 hex，并加 `key_version` 字段支持轮换 |
| S3 | **会话不可撤销**：无服务端 session 表；logout 仅清 Cookie；14 天有效 | `routes/auth.ts:208-211`、`crypto.ts:59-79` | Cookie 被盗无法踢下线；改密码不会失效旧会话。建议加 `users.session_epoch` 并在签名载荷里带上 |
| S4 | **无 CSRF Token**：依赖 `SameSite=Lax` + CORS 白名单 + JSON Content-Type | `app.ts:38`、`routes/auth.ts:98-100` | 当前组合基本够用（Lax 挡跨站 POST），但一旦引入表单/子域即失效。建议关键写操作加 Origin 校验 |
| S5 | **限流仅进程内、按 IP**；`trust proxy` 仅生产开启 | `rate-limit.ts`、`app.ts:35` | 多实例即失效；代理层数变化会让 `req.ip` 变成代理地址 → 全站共享配额。建议部署文档固定拓扑，或外置限流 |
| S6 | **内容审核默认最弱档**：`keyword`；外部审核超时降级不阻断 | `moderation.ts:99-146`、`docker-compose.yml:31` | 合规风险由运营承担；生产应 `aliyun` + 关键词兜底，并监控 `degraded` |
| S7 | **PII 日志**：`login_failed` 记录 email；`api_key_saved` 记录 last4 | `routes/auth.ts:194`、`routes/credentials.ts:36` | last4 可接受；email 属 PII，建议哈希或去掉 |
| S8 | **无管理员鉴权体系**：运营改 `users.plan` 靠 SQL，无审计 | 无 admin 路由；`docs/plan.md:998` | 内部人误操作/越权无法追溯。建议加最小 admin CLI 并写 `billing_events`/`admin_events` |
| S9 | **删除账号留痕**：`moderation_logs` 无外键，删号后仍留 `user_id + text_hash`（无原文） | `db.ts:298-314`、`routes/auth.ts:419-422` | 合规上通常可接受（不可逆哈希），但需法务确认保留期限 |
| S10 | **密钥轮换无迁移路径**：换 `MASTER_KEY` 即所有用户 Key 与提示词段不可解密 | `docs/deploy.md:45` | 已有文档警示，但无代码支持。建议双密钥读取（新写新钥、旧钥可解） |

**做得好的安全设计（应保留）**：
- 用户 API Key 只存密文 + 后四位，永不回显（`routes/credentials.ts`、`auth.ts:260-262`）。
- 微信回调：原始 body 验签 + 5 分钟时间戳容差 + AES-GCM 解密 + 金额校验 + 条件更新幂等（`billing/wechat.ts`、`fulfillment.ts`）。
- 所有权校验统一走 `ownBook` / `ownChapter`（JOIN books），不信任前端传入的 book_id（`auth.ts:36` 注释、`routes/chapters.ts:26-31`）。
- 日志与 Sentry 双侧脱敏（`logger.ts:8-19`、`observability.ts:11-45`）。
- 提示词覆盖 8 条不变量：白名单、加密存储、只追加、无 HTTP 管理端点、质量口径不可覆盖（`prompt-store.ts`、`docs/plan.md:184-196`）。

### 9.3 需要向原作者确认的问题清单

1. **部署现状**：是否已在生产运行？域名/备案/HTTPS 是否就绪？`deploy/data` 里的库是演示还是真实数据？
2. **人工任务进度**：微信商户、SMTP、Sentry、法务终审（H1–H4）分别到哪一步？`docs/plan.md:966-972` 台账为何全未勾选？
3. **Prisma 的定位**：是"未来迁移目标"还是"已废弃设计"？若是前者，是否接受先补 9 张表 + 缺失列？
4. **单实例约束**：未来 6 个月是否有扩容/多实例计划？若有，队列与 SSE 必须优先外置。
5. **canon 并发**：是否有意让设定卡绕过队列？多用户同时建书时是否遇到过 DeepSeek 429？
6. **测试数量口径**：README 的 157 例是历史快照还是另有分支？以哪个为准？
7. **`MASTER_KEY` 轮换**：是否已有运维流程？是否接受加 `key_version` 做双密钥迁移？
8. **运营后台**：是否计划做 admin UI/RBAC？当前改 plan 的 SQL 流程由谁执行、如何审计？
9. **旧 n8n 资产**：`../workflows/novel-volume-prod.js` 是否还需保持同步？提示词改动以哪边为准？
10. **产品边界**：导出之后是否有"投稿/发布"规划？（当前明确不做，若要做会影响领域模型。）

### 9.4 缺失文档 / 配置

| 缺失项 | 影响 | 优先级 |
| --- | --- | --- |
| OpenAPI / 接口契约文件 | 55 个端点只能读代码；前端类型手写（`lib/types.ts`）易漂移 | P1 |
| 数据库 ER 图 / 字段字典 | 22 张表靠读 `db.ts`；JSON 列结构无 schema | P1 |
| ADR（架构决策记录）目录 | 决策散落在 `docs/plan.md` 的流水账里 | P2 |
| 容量与性能基线 | 无并发/耗时/成本数据 | P1（上线前） |
| 备份恢复演练记录 | 文档要求"上线一周内至少一次"，无记录 | P0（上线前） |
| ESLint/Prettier 配置 | 无统一风格门禁 | P2 |
| 前端组件测试 / E2E 在 CI | 仅单测 + 手动 smoke；Playwright 脚本未进 CI | P1 |

---

## 十、快速上手行动计划

### 第 1 天：跑起来 + 建立地图（约 6 小时）

| 步骤 | 动作 | 产出 |
| --- | --- | --- |
| 1 | 读 `README.md` → `package.json` → `apps/api/src/index.ts` → `app.ts` → `config.ts` | 能画出"浏览器 → 中间件 → 路由 → 领域 → DB"的 5 层链路 |
| 2 | `npm install && npm run seed && npm run dev`，用 demo 账号走完：建书 → 生成设定卡 → 生成 1 章 → 改稿 → 导出 | 一条真实数据在你的库里 |
| 3 | 打开 `/api/health`，对照 `checks` 字段理解降级策略（db/jobsBacklog/moderation/sentry/mail） | 知道每个外部依赖"没配会怎样" |
| 4 | `npm test`（应 379 通过）+ `npm run typecheck` | 确认基线干净 |
| 5 | 读 `db.ts` 表 DDL，手画 ER 图（Book/Volume/Chapter/Version/Job/GenerationLog/Order） | 一张 ER 图 |
| 6 | 读 `packages/engine/src/qc.ts` + `constants.ts`，用 1 段真实章节跑 `runQc` 看输出 | 理解"质量门"到底是什么 |

### 第 3 天：吃透两条主链路 + 失败路径（约 3 天累计）

| 步骤 | 动作 | 验证点 |
| --- | --- | --- |
| 1 | 逐行读 `generation.ts`（684 行）+ `job-queue.ts` + `quotas.ts` | 能口述：幂等在哪、额度何时扣/放、重启如何续跑 |
| 2 | 逐行读 `routes/books.ts` 的 create / plan / generate / export 四段 | 能列出每条业务规则对应的 HTTP 状态码 |
| 3 | 故障演练（本地）：<br>① 不绑 Key → 演示模式<br>② 把 `wordsPerChapter` 调到 1800 生成 → 观察 QC 是否频繁失败<br>③ 手工把 `MASTER_KEY` 改错 → 观察 `api_key_decrypt_failed` 与演示回退<br>④ 生成中 kill 进程 → 重启看 `recoverStaleJobs` 是否续跑<br>⑤ 用 `curl` 触发 409（并发保存同一章） | 每条都能在日志/Sentry/DB 中找到证据 |
| 4 | 读 `billing/wechat.ts` + `fulfillment.ts` + `routes/billing.ts`，`PAYMENT_MOCK=1` 走一遍下单→模拟支付→升级→额度变化 | 理解"钱"的幂等与审计 |
| 5 | 读 `docs/postgres-migration.md` + `docs/deploy.md` | 知道为什么暂缓 PG、上线要做什么 |
| 6 | 跑 `npm run db:metrics`、`npm run db:backup`、`npm run db:verify` | 运维动作不是纸上的 |

### 第 1 周：改三个小需求验证理解（由易到难）

| 顺序 | 改动 | 目的 | 涉及文件 |
| --- | --- | --- | --- |
| 1 | 修文档漂移：README 测试数量、Prisma 一致性表述、`docs/plan.md` 重复标题 | 低成本验证你读懂了仓库 | `README.md`、`docs/plan.md` |
| 2 | 给书架列表消除 N+1：`progressOf` 改为一次 GROUP BY | 验证你理解了数据层与路由边界 | `routes/books.ts`、`db.ts` |
| 3 | 把 canon 任务接入 `job-queue`（并发上限 + 优先级 + 重启可恢复） | 验证你理解了队列、恢复、幂等三者的耦合 | `canon.ts`、`generation.ts`、`job-queue.ts` |
| 4（可选） | 加 `ESLint + Prettier` 并接入 CI | 验证你对工程门禁的把握 | 根目录配置、`ci.yml`、`package.json` |

> 每改一项都必须：`npm test` 全绿 + `npm run typecheck` 0 error + 手工验证对应链路。项目现有测试对"幂等/乐观锁/支付履约/审核降级"覆盖较好，改动容易获得反馈。

### 建议画的 4 张图

1. **C4 Container 图**：Browser / Caddy / Express / SQLite / DeepSeek / 微信 / SMTP / Sentry。
2. **生成时序图**：`POST generate` → job → queue → ensureVolume → produceChapter（含 QC/审稿/重写循环）→ 落库 → SSE。
3. **ER 图**：以 Book 为中心，标出 3 个唯一约束（`chapters(book_id, chapter_index)`、`volumes(book_id, volume_index)`、`jobs` 两条部分唯一索引）与 `generation_logs` 的双重角色。
4. **任务/订单状态机**：`jobs: queued → running → succeeded|failed`；`orders: created → paid → fulfilled`，并标注 `cancelled/expired` 与幂等闸门。

---

## 十一、证据与置信度

### 11.1 有明确文件证据的结论（高置信）

| 结论 | 证据 |
| --- | --- |
| 产品定位、用户、成本模型、验收标准 | `README.md:1-9,133-138` |
| 技术栈与版本 | 三个 `package.json`、`vite.config.ts`、`vitest.config.ts`、`Dockerfile` |
| 55 个 API 端点 | `routes/*.ts`（本地 grep 实测 55）+ `docs/plan.md:308-320` |
| 22 张表与索引 | `db.ts:21-359,550-584` |
| 测试 48 文件 / 379 例全绿 | 本地实测（11.85s） |
| 质量门规则（1800–2800 字、AI 词 ≤3、禁意象 0、引号外"我" 0） | `engine/constants.ts:9-23`、`qc.ts:55-92` |
| 重写最多 2 轮 → `needs_review` | `generation.ts:504-536` |
| 额度/方案/试用口径 | `plans.ts:24-28`、`quotas.ts` |
| 单实例约束与 SQLite 选型 | `docker-compose.yml:1-4`、`docs/postgres-migration.md:1-20` |
| 生产密钥守卫 | `config.ts:65-85` |
| 微信支付验签/幂等/对账 | `billing/wechat.ts`、`fulfillment.ts`、`maintenance.ts` |
| 内容审核四场景与降级 | `moderation.ts`、`docs/compliance.md:1-40` |
| Prisma 未安装、schema 漂移 | `grep prisma` 无依赖；13 model vs 22 表 |
| 无 ESLint/Prettier | 根目录无配置、`package.json` 无 lint 脚本 |

### 11.2 合理推断（中置信，需与作者确认）

| 推断 | 依据 | 不确定性 |
| --- | --- | --- |
| 目标是"单机 + 小团队运营"，短期不扩容 | compose 注释、进程内设施、`docs/deploy.md:6-7` | 可能已有扩容计划未写进仓库 |
| 真实用户量很小（十级并发） | 文档自述、SQLite 选型、无压测 | 无运营数据 |
| 尚未真实上线收款 | 人工任务台账全未勾选、`PAYMENT_MOCK` 仍存在 | 可能已小范围内测 |
| canon 绕过队列是重构遗留而非故意 | `job-queue` 注释描述"改造前入队即执行"，canon 未同步改造 | 也可能是有意（建书要快） |
| 前端无数据层是刻意做减法 | README 技术取舍、页面结构 | 也可能是待补 |
| `apps/web/dist` 会被 API 托管导致本地旧版 | `app.ts:92-96` 的 `existsSync` | 需实际访问 :8787 验证 |

### 11.3 完全未知（仓库内无依据）

- 生产服务器配置、真实 QPS、平均生成耗时与 token 成本。
- DeepSeek 实际生成质量（所有测试与演示均为 mock 或夹具）。
- 微信商户、SMTP、Sentry 的真实配置状态。
- 法务对 AI 标识文案的最终结论。
- 竞品/市场定位与定价验证数据。
- 是否有仓库外的设计稿、PRD、用户访谈记录。

### 11.4 建议补充的文件清单（按优先级）

| 优先级 | 文件 / 信息 | 为什么需要 |
| --- | --- | --- |
| **P0** | 生产 `.env` 的**脱敏**键名清单（不含值）、部署拓扑图 | 判断生产与仓库配置是否一致 |
| **P0** | 备份恢复演练记录、`db:metrics` 一次真实输出 | 上线前必须验证"备份可用" |
| **P0** | 微信商户 / SMTP / Sentry 的配置状态（已配/未配） | 决定能否开放真实收款 |
| **P1** | PRD 或需求文档、设计稿 | 判断代码是否偏离产品意图 |
| **P1** | 历史 n8n 工作流 `novel-workflows/novel-volume-prod.js` | 对照提示词与 QC 的移植是否完整 |
| **P1** | 用户反馈 / 埋点分析（`events` 表导出） | 判断哪些功能真被使用 |
| **P2** | CI 最近 10 次运行记录、Sentry 项目截图（脱敏） | 评估质量门是否真的在跑 |
| **P2** | 旧版 SQLite 库样本（脱敏） | 验证轻量迁移在真实老库上的行为 |

---

## 附：一页纸速览

```
是什么：面向个人网文作者的长篇创作 SaaS（设定卡 → 卷/章生成 → 质量门 → 改稿台 → 导出）
技术：TypeScript 全栈 | React 18 + Vite + Tailwind | Express 4 + zod | SQLite(node:sqlite) | 无 ORM/无 Redis/无 MQ
核心：packages/engine 纯函数（提示词 + QC + 审稿判定）| generation.ts 编排 | 22 表 | 55 端点
跑起来：npm install → npm run seed → npm run dev（:5173 / :8787）| demo@molan.app / demo1234
测试：npm test（48 文件 / 379 例，实测 11.85s 全绿）
部署：docker compose（api + caddy）| SQLite 单文件 + 卷挂载 | 单实例，禁止扩容
最大风险：单进程设施（不可扩容）| canon 绕过队列 | Prisma schema 漂移 | 会话不可撤销 | 无 Lint
最该先读：README → app.ts → db.ts → routes/books.ts → generation.ts → engine/qc.ts → job-queue.ts
第一个改动能练手：书架 N+1 → canon 接入队列 → 加 ESLint
```
