# 墨阑 · 长篇创作工作台

把 `../workflows/novel-volume-prod.js` 里那套 n8n 流水线产品化后的 Web 应用：一句设定建书 → 设定卡锁定 → 卷/章生成 → 质量门 → 三栏改稿台 → 导出投稿稿。

**定位**：可投稿的初稿 + 可控的改稿台。不是"一键成书"。
**用户**：同时维护 1–3 本书的个人网文作者。
**成本模型**：BYO（用户自带 DeepSeek API Key），平台不代付 token。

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
- 绑定路径：设置 → DeepSeek API Key → 保存 → 测试连接。

其他命令：

```bash
npm test             # 单测 + API 集成测试（当前 58 例）
npm run typecheck    # 三个 workspace 全量类型检查
npm run build        # 构建 Web，API 会直接托管 dist
npm run smoke        # 端到端冒烟：登录→保存→版本→回滚→导出→生成→幂等→SSE
npm run db:backup    # 书稿库在线备份（VACUUM INTO，运行中可执行）
npm run db:verify    # 校验当前库或指定备份的完整性（PRAGMA integrity_check）
npx tsx packages/engine/evals/run-eval.ts   # 黄金集回归（真实章节）
```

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
   ├── Generation（进程内队列 + SSE 进度）
   ├── Credentials（AES-256-GCM 信封加密）
   └── SQLite(node:sqlite)  ←→  生产：同款 SQLite（单文件 + 卷持久化；Postgres 迁移已暂缓）
          │
          └── DeepSeek API（用户自带 Key；无 Key 走 mock）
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
├── prisma/schema.prisma  # Postgres 模型（迁移暂缓，保留为设计参考，与 SQLite 表结构一致）
├── deploy/            # Dockerfile + compose + Caddyfile
└── .github/workflows  # typecheck → test → 黄金集 → build
```

---

## 与旧项目的关系

| 旧资产 | 新位置 | 处理方式 |
| --- | --- | --- |
| `novel-volume-prod.js` 提示词与 QC | `packages/engine/src/{prompts,qc,review}.ts` | 逐条移植，参数化书名/题材/平台 |
| `analyze_prose.py` 指标口径 | `packages/engine/src/metrics.ts` | 同口径重写，补充钩子判断 |
| 飞书 5 张表 | `apps/api/src/db.ts` + `prisma/schema.prisma` | 关系化；`UNIQUE(book_id, chapter_index)` 取代"先查后写" |
| MemMachine 前 3 章记忆 | `chapters.summary` + SQL 取最近 3 章 | 现有用法是纯 SQL，不需要向量库 |
| n8n 工作流 | 不再作为对外引擎 | 仅保留为内部提示词实验台（许可与可维护性原因） |

---

## 关键取舍

1. **技术栈**：Web 端按交付环境使用 Vite + React 18（非 Next.js）；API 用 Express 而非 NestJS，减少启动与依赖成本，分层仍按 module/route 划分。
2. **数据库**：开发与生产均为 `node:sqlite` 单文件，生产通过卷挂载持久化，备份用 `VACUUM INTO` 在线快照。Postgres 迁移已暂缓（`docs/postgres-migration.md`），schema 与 DataStore 抽象保留，出现多实例/高并发需求时再启用。
3. **队列**：当前进程内串行队列（一本书同时只跑一卷），接口已按任务模型设计，Phase 2 可平移到 BullMQ + Redis（compose 已预留）。
4. **幂等**：`ON CONFLICT (book_id, chapter_index) DO NOTHING` + 章号唯一约束，修复了旧流水线"写节点配 retryOnFail + 无 client_token"的双写风险。
5. **演示模式**：无 Key 时返回固定演示稿并在 UI 明示，避免把假内容当成真实产出。
6. **方案限额**：`users.plan` 控制配额（trial：1 本 / 每卷 3 章；creator：3 本；studio：不限），建书与建卷时服务端强制。支付未接入，仅做能力边界。

---

## 验收对照

- 新用户 30 分钟内完成：注册 → 绑定 Key → 建书 → 生成一卷 → 编辑 → 导出。
- 重复触发同一卷：0 章新增；删除单章后重跑：只补那一章。
- 编辑保存：生成新版本，可 diff、可回滚，刷新不丢。
- 生成失败：单章失败不阻塞整卷，任务记录失败原因，章节可重试。

## 生产化清单

已完成（2026-10-23）：

- [x] 账号注销与全量数据导出（`DELETE /api/me`、`GET /api/me/export`）
- [x] 邮箱验证与密码重置接口（一次性令牌 + 限流；真实 SMTP 通道待接）
- [x] 用户协议 / 隐私政策 / 内容规范页面（`/terms`、`/privacy`、`/content-policy`）
- [x] 请求级追踪与访问日志（`X-Request-Id`），健康检查包含数据库状态
- [x] 容器日志轮转、`.dockerignore`、`npm ci`、CI 依赖审计
- [x] 生产部署手册与备份校验脚本（`docs/deploy.md`、`npm run db:verify`）

待完成：

- [ ] 订阅支付（方案限额已实现，支付渠道未接入）
- [ ] 邮件通知与真实 SMTP 通道（站内通知已实现；验证/重置邮件当前为 console 通道）
- [ ] docx 导出（当前 TXT）
- [ ] Sentry / OpenTelemetry（当前为结构化 JSON 日志 + requestId + 请求级脱敏）
- [ ] 内容安全审核与 AI 生成内容标识（合规前置条件）
- [ ] Postgres 迁移（已暂缓，单机 SQLite 满足当前规模，见 `docs/postgres-migration.md`）
