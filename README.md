# 墨阑 · 长篇创作工作台

把 `../workflows/novel-volume-prod.js` 里那套 n8n 流水线产品化后的 Web 应用：一句设定建书 → 设定卡锁定 → 卷/章生成 → 质量门 → 三栏改稿台 → 导出投稿稿。

**定位**：可投稿的初稿 + 可控的改稿台。不是"一键成书"。
**用户**：同时维护 1–3 本书的个人网文作者。
**成本模型**：BYO（用户自带国内模型厂商 API Key），平台不代付 token。

---

## 快速开始

```bash
cd novel-saas
npm install          # Node ≥ 22（本地使用 Node 24 内置 SQLite）
npm run seed         # 写入演示账号与一本已产出 5 章的样书
npm run dev          # API :8787 + Web :5173
```

打开 http://localhost:5173 ，用 **demo@molan.app / demo1234** 登录。

- 未绑定 Key 时自动进入**演示模式**：生成内容是固定演示稿，界面会明确标注。
- 绑定路径：设置 → 模型 API Key → 选择国内厂商/模型 → 保存 → 测试连接；厂商与安全边界见 [`docs/llm-providers.md`](docs/llm-providers.md)。

其他命令：

```bash
npm test             # 单测 + API 集成测试（以实际输出为准，CI 每次推送都跑）
npm run typecheck    # 三个 workspace 全量类型检查
npm run build        # 构建 Web，API 会直接托管 dist
npm run smoke        # 端到端冒烟：登录→保存→版本→回滚→导出→生成→幂等→SSE
npm run db:backup    # 书稿库在线备份（VACUUM INTO，运行中可执行）
npm run db:verify    # 校验当前库或指定备份的完整性（PRAGMA integrity_check）
npm run db:metrics   # 库大小 / WAL / 备份年龄 / 写锁 p95 / 任务积压巡检
npm run billing:reconcile   # 支付对账（0 差异退出码 0，有差异退出码 1）
npx tsx packages/engine/evals/run-eval.ts   # 黄金集回归（真实章节）
```

> 支付本地联调：`PAYMENT_MOCK=1 npm run dev`，下单后在升级弹窗点「模拟支付成功」即可走通履约与轮询；
> 生产配置与运维见 [`docs/billing.md`](docs/billing.md)。

### 数据备份与恢复

书稿存在 `.data/novel.db`（SQLite）。备份用 `VACUUM INTO` 生成一致快照，服务运行中即可执行：

```bash
npm run db:backup                                                  # → .data/backups/novel-<时间戳>.db，默认保留 14 份
npm run db:backup -- --keep 30                                     # 调整保留份数
npm run db:backup -- --list                                        # 查看已有备份
npm run db:restore -- .data/backups/novel-2026-10-23T09-47-11.db    # 恢复（会先把当前库另存为 .bak）
```

`deploy/docker-compose.yml` 已把宿主机 `./data` 挂到容器 `/app/.data`，备份文件落在宿主机，容器重建不影响数据。

### 生产部署

单机部署基线见 [`docs/deploy.md`](docs/deploy.md)：Docker Compose 起 `api` + `caddy`（自动 HTTPS），
书稿库以 SQLite 单文件落在宿主机 `deploy/data/novel.db`，容器日志按 10MB × 3 轮转。
Postgres 迁移已暂缓，原因与恢复条件见 [`docs/postgres-migration.md`](docs/postgres-migration.md)。

---

## 架构

```
浏览器 (React 18 + Vite + Tailwind)
   │  /api  (Vite dev proxy / 生产同域)
Nest 之外的轻量 Express API  :8787
   ├── Auth（scrypt + HMAC 签名 Cookie）
   ├── Books / Chapters / Versions（所有权校验）
   ├── Generation（进程内队列 + SSE 进度）+ 内容审核
   ├── Billing（微信 Native 下单 / 回调验签 / 幂等履约 / 对账）
   ├── Mail（SMTP + outbox 重试）与 Observability（Sentry + JSON 日志）
   ├── Credentials（AES-256-GCM 信封加密）
   └── SQLite(node:sqlite)  ←→  生产：同款 SQLite（单文件 + 卷持久化；Postgres 迁移已暂缓）
          │
          └── 国内模型厂商 API（DeepSeek/硅基流动/月之暗面/智谱/百炼；用户自带 Key）
```

**核心资产在 `packages/engine`**：从 n8n Code 节点逐行抽取的纯函数，包括
`buildChapterPrompt` / `buildReviewPrompt` / `buildRewritePrompt` / `runQc` /
`parseReview` / `p0NarrativeCount` / `decide` / `analyzeProse`。
它们不改 I/O，只做文本判定，因此可以被单测与黄金集锁定。

| 判定 | 规则 | 出处 |
| --- | --- | --- |
| 字数硬门 | 1800–2800（去空白） | `novel-volume-prod.js:488` |
| AI 套话 | 12 词合计 ≤ 3 | `:490` |
| 禁意象 | 必须为 0 | `:491` |
| 引号外「我」 | 必须为 0 | `:492` |
| 通过 | QC 无硬伤 且 叙事类 P0 = 0 | `:585` |
| 重写 | 最多 2 轮，仍不过 → `needs_review` | `:560,612` |

---

## 目录

```
novel-saas/
├── apps/web           # 落地页 / 书架 / 建书向导 / 三栏工作台 / 看板 / 设置
├── apps/api           # Express + node:sqlite，含认证、密钥托管、生成队列、SSE、导出
├── packages/engine    # 提示词 + 质量门 + 审稿判定 + 指标（纯函数，有测试）
├── deploy/            # Dockerfile + compose + Caddyfile
└── .github/workflows  # typecheck → test → 黄金集 → build
```

---

## 与旧项目的关系

| 旧资产 | 新位置 | 处理方式 |
| --- | --- | --- |
| `novel-volume-prod.js` 提示词与 QC | `packages/engine/src/{prompts,qc,review}.ts` | 逐条移植，参数化书名/题材/平台 |
| `analyze_prose.py` 指标口径 | `packages/engine/src/metrics.ts` | 同口径重写，补充钩子判断 |
| 飞书 5 张表 | `apps/api/src/db.ts` | 关系化；`UNIQUE(book_id, chapter_index)` 取代"先查后写" |
| MemMachine 前 3 章记忆 | `chapters.summary` + SQL 取最近 3 章 | 现有用法是纯 SQL，不需要向量库 |
| n8n 工作流 | 不再作为对外引擎 | 仅保留为内部提示词实验台（许可与可维护性原因） |

---

## 关键取舍

1. **技术栈**：Web 端按交付环境使用 Vite + React 18（非 Next.js）；API 用 Express 而非 NestJS，减少启动与依赖成本，分层仍按 module/route 划分。
2. **数据库**：开发与生产均为 `node:sqlite` 单文件，生产通过卷挂载持久化。备份用 `VACUUM INTO` 在线快照，**快照先经 `PRAGMA integrity_check` 校验，再用 `MASTER_KEY` 加密为 `.db.enc`**；恢复时先校验完整性再覆盖，密钥不匹配直接拒绝且不动现有库。旧的明文 `.db` 备份仍可恢复。日志类表按保留期自动清理（`llm_calls` 30 天 / `events` 90 天 / 已读通知 30 天 / `generation_logs` 90 天，可用 `RETENTION_*` 覆盖、`RETENTION_DRY_RUN=1` 只统计）。Postgres 迁移已暂缓（`docs/postgres-migration.md`），schema 与 DataStore 抽象保留，出现多实例/高并发需求时再启用。
3. **队列**：进程内调度器（`apps/api/src/job-queue.ts`）——全局并发上限默认 2（`MAX_CONCURRENT_JOBS` 可配）、按方案优先（工作室 > 创作者 > 试用，同优先级 FIFO、不抢占运行中的任务）、服务重启后按 `generation_logs` 的 reserved 记录**续跑剩余章节**。仍是单进程实现：**多实例部署前必须外置**（BullMQ + Redis），`deploy/docker-compose.yml` **目前未预置** Redis。
4. **幂等**：`ON CONFLICT (book_id, chapter_index) DO NOTHING` + 章号唯一约束，修复了旧流水线"写节点配 retryOnFail + 无 client_token"的双写风险。
5. **演示模式**：无 Key 时返回固定演示稿并在 UI 明示，避免把假内容当成真实产出。
6. **方案限额与支付**：`users.plan` 控制配额，**限额只有 `apps/api/src/plans.ts#PLAN_LIMITS` 一个事实源**（试用 1 本 / 每天 1 章（新章与重生成合计）/ 每卷 3 章；创作者 3 本 / 每本每天 4 章 / 每卷 18 章；工作室 6 本 / 每本每天 6 章 / 每卷 30 章），建书与建卷时服务端强制，应用内购买弹窗的权益文案由它派生。微信 Native 支付已接入：服务端价目表计价、回调验签 + 幂等履约、到期 3 天宽限后降级；未配置商户参数时降级为后台手动开通。

---

## Writing Profile Engine（创作画像）

建书时可选择一份**结构化创作画像**（六维：题材、叙事、故事引擎、结尾、市场、世界观机制），
随后注入 canon / 卷蓝图 / 章节 / 审稿 / 重写 / 摘要；任务与章节各留一份画像快照用于追溯。

- 10 个一级题材 · 21 个二级细分 · 8 种文风 · 6 种节奏 · 4 种视角 · 7 种故事驱动力 · 3 档钩子强度；
- 开关 `WRITING_PROFILE_ENGINE=off | new_books（默认） | all`：`off` 时全部回退旧提示词；
- 旧书（`writing_profile_json IS NULL`）保持 legacy，提示词**逐字不变**；
- 新接口：`GET /api/profiles/options`、`PATCH /api/books/:id/profile`、`GET /api/books/:id/profile-history`、
  `GET/POST /api/books/:id/commercial-reviews`（仅 opening：前 5 章）、`GET/POST /api/books/:id/submissions`；
- 新表：`commercial_reviews`、`submission_records`、`profile_change_logs`（+12 个可空列）；
- 评测 CLI（默认 dry-run）：`npm run eval:target`、`npm run eval:blind`、`npm run eval:report`。

## 验收对照

- 新用户 30 分钟内完成：注册 → 绑定 Key → 建书 → 生成一卷 → 编辑 → 导出。
- 重复触发同一卷：0 章新增；删除单章后重跑：只补那一章。
- 编辑保存：生成新版本，可 diff、可回滚，刷新不丢。
- 生成失败：单章失败不阻塞整卷，任务记录失败原因，章节可重试。

## 生产化清单

已完成（2026-10-23）：

- [x] 账号注销与全量数据导出（`DELETE /api/me`、`GET /api/me/export`）
- [x] 邮箱验证与密码重置接口（一次性令牌 + 限流）
- [x] 用户协议 / 隐私政策 / 内容规范页面（`/terms`、`/privacy`、`/content-policy`）
- [x] 请求级追踪与访问日志（`X-Request-Id`），健康检查包含数据库状态
- [x] 容器日志轮转、`.dockerignore`、`npm ci`、CI 依赖审计
- [x] 生产部署手册与备份校验脚本（`docs/deploy.md`、`npm run db:verify`）

已完成（2026-10-24）：

- [x] 内容安全审核（关键词兜底 + 阿里云适配器）与 AI 生成标识（显式文案 + 隐式元数据 + 留痕）
- [x] 真实 SMTP 通道与 `mail_outbox` 重试（验证 / 重置 / 任务完成 / 支付收据）
- [x] Sentry 前后端接入、PII 脱敏、Cron 监控与四类告警
- [x] DOCX 导出（封面、目录域、标题层级、页脚、核心属性），TXT 保持兼容
- [x] 微信 Native 支付（服务端价目表、回调验签、幂等履约、对账、到期降级）
- [x] Postgres 暂缓期措施：SQLite 参数、单写约束、`db:metrics` 阈值监控与恢复 runbook

仍需人工完成（见 `docs/manual-tasks.md`）：

- [ ] 生产服务器 / 域名 / 备案 / 密钥注入
- [ ] 微信商户资质、SMTP 域名验证、Sentry 项目创建
- [ ] 法务文本与 AI 标识文案终审
- [ ] 首次真实小额支付联调与备份恢复演练

Postgres 迁移仍暂缓，恢复条件与执行步骤见 [`docs/postgres-migration.md`](docs/postgres-migration.md)。
