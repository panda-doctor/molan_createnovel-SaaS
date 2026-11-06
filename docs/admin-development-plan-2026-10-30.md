# 管理后台完善开发方案（分阶段实施）

> **依据**：[`admin-review-2026-10-30.md`](admin-review-2026-10-30.md)
> **对象**：`novel-regulation`（前端）+ `novel-saas` 的 admin 后端
> **基线**：2/10 菜单模块可用，8 个占位；后端 3 组 10 个端点；`tsc` 0；无 git/CI/测试
> **估算口径**：单人全栈、含测试，±30%；不含微信商户证书、备案等外部等待
> **已定决策（2026-10-30）**：部署拓扑 = **子域 `admin.<domain>`**；人力 = **单人全栈**。以下排期按此执行。
> **使用方式**：按 M0 → M7 顺序推进；每个任务前的 `[B]/[F]/[D]/[T]` 分别代表后端/前端/数据/测试。

---

## 1. 目标与总原则

### 1.1 目标

把管理后台从"用户 + 管理员两组可用"推进到"10/10 模块可用、可安全上线"：

- 10 个菜单模块全部有真实页面与后端接口，不再出现 `PagePlaceholder`。
- P0（部署、审计、强制改密、重置/强制下线、订单只读）全部关闭。
- P1（退款、内容/生成排障、提示词、补额度）按决策落地。
- 有 git、CI、后端集成测试、前端测试与关键 E2E。
- 有 staging 部署与回滚 runbook。

### 1.2 原则

1. **P0 先行**：先解决"能不能安全用"，再解决"功能全不全"。
2. **后端先行**：8 个占位模块都没有 admin API；先定契约、写接口与测试，再接前端。
3. **每阶段可交付**：每个里程碑结束都能在 staging 演示、能回滚。
4. **写操作必审计**：`requirePermission` + `recordAudit` 同事务；权限最小化；不返回章节正文/支付凭据。
5. **不改 C 端行为**：除"补额度"（若批准）与审核日志补上下文外，用户端接口/页面不变。

### 1.3 非目标

- 不做管理员移动端、暗色模式、i18n。
- 不做 MFA、SSO（可在 M7 后单独立项）。
- 不重写 C 端用户体系；后台继续独立 `admin_users`。
- 不把 `novel-regulation` 合并进 `novel-saas` monorepo（本轮保持独立仓，契约先行）。

---

## 2. 里程碑与优先级

| 阶段 | 优先级 | 周期（单人） | 内容 | 依赖 | 退出标准 |
|---|---|---|---|---|---|
| **M0 工程与部署基线** | P0 | 3–5 天 | git/CI/lint/测试基线；部署拓扑；登录落点；契约文档 | — | staging 可登录；CI 绿 |
| **M1 审计与管理员安全** | P0 | 5–7 天 | 审计读；强制改密；重置密码；强制下线 | M0 | 所有 admin 写操作可追溯；初始密码不能调其他接口 |
| **M2 财务/订单只读** | P0 | 5–7 天 | 订单列表/详情/筛选；billing_events；权限；用户详情小补 | M0 | finance 能对账 |
| **M3 退款与对账** | P1 | 4–7 天 | 退款人工登记；订单状态；对账视图 | M2 | 退款可追溯、不可重复 |
| **M4 内容与生成排障** | P1 | 7–10 天 | 审核日志；任务/失败明细/重试；申诉（可选） | M0 | support 能定位并重试失败章节 |
| **M5 提示词与额度** | P1 | 4–6 天 | 提示词只读+激活（或移除菜单）；补额度（若批准） | M0 + 决策 | 决策落地；ops 不必登服务器 |
| **M6 看板/反馈/线索** | P2 | 5–7 天 | 聚合看板；反馈处理；线索处理/导出 | M2、M4 | 首屏有用；support 能闭环 |
| **M7 工程收尾与验收** | 收尾 | 5–7 天 | 测试/E2E；拆包；安全复核；文档 | 全部 | 10/10 无占位；staging 验收 |

**总量**：38–56 人日；1 人约 8–12 周，2 人（前后端并行）约 5–6 周。

### 2.1 模块 → 阶段映射（10 个菜单叶子）

| 菜单模块 | 主要阶段 | 类型 |
|---|---|---|
| 数据看板 | M6 | 新建 |
| 用户管理 | 已可用；M2 补详情、M5 补额度 | 增强 |
| 订单与账务 | M2（只读）+ M3（退款） | 新建 |
| 提示词管理 | M5（决策后开放或移除菜单） | 新建/移除 |
| 审核日志 | M4 | 新建 |
| 生成日志 | M4 | 新建 |
| 质量反馈 | M6 | 新建 |
| 企业线索 | M6 | 新建 |
| 审计日志 | M1 | 新建 |
| 管理员管理 | 已可用；M1 补重置密码/强制下线 | 增强 |

---

## 3. 逐阶段实施计划

### M0 工程与部署基线（P0，3–5 天）

**目标**：让后续每个模块都有"可构建、可测试、可部署、可回滚"的底座。

#### 任务清单

- [ ] `[D]` **部署拓扑已定：子域 `admin.<domain>`**。DNS 加一条 `admin` 的 A/CNAME 记录；Caddy 静态托管 + `handle /api/*` 反代 `api:8787`；Vite `base`/Router `basename` 均不改。
- [ ] `[B]` `ADMIN_ORIGIN` 加入 `novel-saas/.env.example` 与 `deploy/docker-compose.yml`（即使走反代也保留，便于直连调试）。
- [ ] `[D]` Caddy 增加 admin site block：`root * /srv/admin`、`handle /api/*`、`try_files {path} /index.html`、`file_server`、安全头。
- [ ] `[D]` compose 挂载 `./admin-dist:/srv/admin:ro`；部署脚本把 `novel-regulation/dist` 同步到该目录。
- [ ] `[D]` 写 admin runbook：建首个超管（`seed:admin`）、开 HTTPS、验证 `/api/health`、回滚方式。
- [ ] `[F]` `novel-regulation` 初始化 git + 首次提交；`.gitignore` 保留 `node_modules/`、`dist/`。
- [ ] `[F]` `package.json` 增加 `verify`（typecheck + build + test）、`lint`、`format`；CI workflow 跑 `verify`。
- [ ] `[F]` 引入 ESLint + Prettier；先修基线错误，不追求全量重排。
- [ ] `[F]` 引入 Vitest + React Testing Library；先测 `utils/menu`、`RequirePermission`、`formatDateTime`。
- [ ] `[F]` 登录成功跳 `/users`（看板仍占位）；`GuestOnly` 同步。
- [ ] `[F]` `ProfileCard` 昵称上限 50 → 40，与后端 `routes/admin/auth.ts:113` 对齐。
- [ ] `[F]` 标记 `components/Chart.tsx`/`echarts` 为待定：M6 看板若复用则保留；否则 M7 统一删除，避免先删后加。
- [ ] `[F]` 加 `ErrorBoundary`（M0 统一加，后续页面复用）。
- [ ] `[D]` 新建 `novel-saas/docs/admin-api.md`：端点、权限码、分页/时间/错误格式；后续每阶段更新。

#### 验收

- staging 打开 `https://admin.<domain>` 能登录并打开用户页；刷新不丢会话。
- CI 在 PR 上跑 typecheck/build/test 全绿。
- `git log` 有基线提交；部署/回滚 runbook 可按步骤复现。

#### 第一周（M0）日历（单人）

| 天 | 任务 | 当日产出 |
|---|---|---|
| Day 1 | DNS 加 `admin` 记录；Caddy admin site block；compose 挂载 `admin-dist`；`ADMIN_ORIGIN` 入配置；本地 `pnpm build` 产出 dist | `https://admin.<domain>` 能打开登录页（静态资源正确） |
| Day 2 | Caddy `/api/*` 反代；`seed:admin` 建首个超管；登录、刷新、Cookie、`/api/health` | 能在 staging 登录并打开用户页 |
| Day 3 | `novel-regulation` git init + 首次提交；`verify` 脚本；CI；ESLint/Prettier；Vitest/RTL 基线 | CI 绿；本地 `npm run verify` 可复现 |
| Day 4 | 登录跳 `/users`；`ProfileCard` 50→40；ErrorBoundary；Chart/echarts 去留标记；`admin-api.md` 初稿 | 快修完成；契约文档可评审 |
| Day 5 | M0 验收、runbook、打 tag/提交；缓冲 DNS/证书等待 | M0 签字，进入 M1 |

> DNS/证书生效可能需要等待；Day 3 的 git/CI 可与等待并行，不必空等。

#### 决策/风险

- 部署已定**子域**；同域 `/admin` 方案仅作背景，不执行。
- 若暂无 GitHub remote：CI 先落为本地 `npm run verify`，有 remote 后再接 Actions。

---

### M1 审计与管理员安全（P0，5–7 天）

**目标**：让"谁改了钱/权限"可追溯；让初始密码不能长期使用；让离职/遗忘密码可处理。

#### 1. 审计可读

- [ ] `[B]` `GET /api/admin/audit`：分页 + 过滤（`adminId`、`action`、`targetType`、`targetId`、`from`、`to`）；返回 `{items,total,page,pageSize}`；`before/after` 解析为对象。
- [ ] `[B]` 权限 `audit:read`（当前仅 super_admin）；只读，不允许改/删。
- [ ] `[D]` 索引：`admin_audit_logs(admin_id, created_at)`、`(action, created_at)`；已有 `created_at`、`(target_type,target_id)`。
- [ ] `[F]` `AuditPage`：表格（时间/管理员/动作/对象/理由/IP）+ 过滤 + JSON 详情抽屉 + 空态/错误态。
- [ ] `[T]` 集成测试：权限、过滤、分页、`before/after`、无写接口。

#### 2. 强制改密

- [ ] `[B]` 新增 `requirePasswordChanged`：在 `requireAdmin` 之后、业务路由之前；放行 `GET/PATCH /api/admin/auth/me` 与 `POST /api/admin/auth/logout`；其余返回 403 `{error:'must_change_password'}`。
- [ ] `[F]` 未改密时 `AdminLayout`/路由守卫强制跳 `/me`，只保留改密与退出；改密成功后刷新 `/me`。
- [ ] `[T]` 测试：初始密码访问 `/admin/users` → 403；改密后 → 200；登出仍可用。

#### 3. 重置密码与强制下线

- [ ] `[B]` `POST /api/admin/admins/:id/reset-password`（`admin:manage`）：生成 16 位一次性密码、`must_change_password=1`、`session_epoch+1`、写审计；响应只返回一次 `initialPassword`。
- [ ] `[B]` `POST /api/admin/admins/:id/force-logout`（`admin:manage`）：`session_epoch+1` + 审计。
- [ ] `[B]` `admin/seed.ts --force` 重置密码时同步 bump epoch（对应 backlog B8）。
- [ ] `[F]` `AdminsTable` 增加"重置密码""强制下线"操作与确认弹窗；重置后复用 `AdminCredentialsModal`。
- [ ] `[T]` 测试：旧 Cookie 立即 401；重置后新密码可登录且 `mustChangePassword=true`；不能对自己操作。

#### 验收

- 审计页能回答"谁在何时把某用户改成 creator、理由是什么"。
- 初始密码无法访问业务接口；重置/强制下线立即使旧会话失效。

---

### M2 财务/订单只读（P0，5–7 天）

**目标**：让 finance 能看订单、对账，不接触支付凭据。

#### 任务清单

- [ ] `[B]` `GET /api/admin/orders`：过滤 `status`、`plan`、`userId`/`q`、`from`、`to`；分页；排序 `created_at desc`；join `users` 返回邮箱/姓名（不返回手机号）。
- [ ] `[B]` `GET /api/admin/orders/:id`：订单 + `billing_events` 时间线；不返回商户证书、回调原文。
- [ ] `[B]` 权限 `order:read`（super_admin/support/finance）；订单金额随订单返回；收入汇总仅 `billing:read`（M6 看板）。
- [ ] `[F]` `OrdersPage`：表格（订单号/用户/方案/金额/状态/渠道/创建/支付）、筛选、分页、详情抽屉、空态/错误态。
- [ ] `[F]` 用户详情抽屉加"查看该用户订单"跳转（带 userId 过滤）。
- [ ] `[T]` 测试：权限矩阵、过滤、分页、金额格式化、无写副作用。

#### 用户详情小补（P1，0.5–1 天）

- [ ] `[B]` admin 用户详情返回 `planExpiresAt`（当前只有 `trialEndsAt`）。
- [ ] `[F]` `UserDetailDrawer` 展示试用到期/方案到期；`UsersPage` 接入后端已支持的 `sort=words|chapters`。
- [ ] `[T]` 权限/PII 口径不变；到期时间为空时显示"—"。

#### 验收

- finance 能按状态/日期筛出待支付/已支付/已开通订单，打开详情看到事件时间线。
- support 只能读，不能退款/改状态；用户详情能看到试用/方案到期。

---

### M3 退款与对账（P1，4–7 天）

**目标**：先让退款"可登记、可追溯"，不强行接微信退款 API。

#### 任务清单

- [ ] `[D]` `orders` 增列：`refund_status`（none/requested/refunded/failed）、`refund_amount_cents`、`refund_reason`、`refunded_at`、`refund_id`；更新 `db.ts` 轻量迁移；补字段迁移测试（`db-verify` 只校验表清单，不校验列）。
- [ ] `[B]` `POST /api/admin/orders/:id/refund`（`order:write`）：校验订单已支付/已开通、金额 ≤ 实付、幂等；写 `orders` + `billing_events` + 审计；状态流转。
- [ ] `[B]` `GET /api/admin/orders?refundStatus=` 支持退款筛选；详情展示退款事件。
- [ ] `[F]` 订单详情加"登记退款"按钮 + 金额/理由表单 + 二次确认；列表加退款状态列。
- [ ] `[D]` 对账口径：与 `billing:reconcile` 脚本一致；先展示差异列表（可选）。
- [ ] `[T]` 测试：重复退款幂等、金额超限 400、非 finance 403、审计落库。
- [ ] **后置**：微信退款 API（`POST /refund` + 回调 + 证书）单独立项，需商户资质；不在本阶段。

#### 验收

- finance 能登记一笔退款并看到事件；重复提交不重复扣减；审计可查。
- 微信端实际退款仍走商户平台人工操作（与 `docs/billing.md` 当前口径一致）。

---

### M4 内容与生成排障（P1，7–10 天）

**目标**：support/ops 能在后台定位"为什么这章失败/被拦"，并发起重试。

#### 1. 审核日志

- [ ] `[D]` `moderation_logs` 增 `chapter_id`、`job_id`（可空）+ 索引；旧数据无法回填，页面标注"历史记录无章节关联"。
- [ ] `[B]` `assertContentAllowed` 入参扩展 `chapterId/jobId`；更新 books/canon/generation/chapters 的调用点。
- [ ] `[B]` `GET /api/admin/moderation`：过滤 `scene/decision/provider/degraded/userId/from/to`；返回哈希、分类、耗时、章节链接；**不返回原文**。
- [ ] `[F]` `ModerationPage`：表格 + 详情抽屉 + 筛选；无原文时明确"仅存哈希"。
- [ ] `[T]` 测试：字段不泄露原文、章节关联、权限。

#### 2. 生成任务排障

- [ ] `[B/D]` 新增 `generation:write` 权限（`PERMISSIONS` + `ROLE_PERMISSIONS` 授予 ops），同步前端 `AdminPermission`；`AuditInput.targetType` 扩展 `moderation/generation/chapter`。
- [ ] `[B]` `GET /api/admin/jobs`：过滤 `status/type/bookId/userId/from/to`；分页；返回 progress/failed/error_code/stage/failures。
- [ ] `[B]` `GET /api/admin/jobs/:id`：任务详情 + `failures[]` + 章节链接。
- [ ] `[B]` `POST /api/admin/jobs/:id/retry`：仅重试失败章节；复用 `regenerateChapter`/`enqueueChapter`；幂等；审计；权限 `generation:write`（新增）或 `admin:manage`（二选一，建议新增并授予 ops）。
- [ ] `[F]` `GenerationPage`：任务列表 + 详情 + 失败章节表 + 重试按钮。
- [ ] `[T]` 测试：失败明细解析、重试只补失败章、重复点击幂等、权限。

#### 3. 申诉（可选）

- [ ] `[D]` `moderation_appeals` 表（章节/用户/理由/状态/处理人/结论/时间）。
- [ ] `[B/F]` 列表 + 状态流转 + 审计；若产品暂不做，先记工单并在页面注明。

#### 验收

- support 能打开失败任务，看到第 N 章失败原因，点重试只补该章。
- ops 能看到审核决策与分类，但看不到被审核原文。

---

### M5 提示词与额度（P1，4–6 天，含决策门）

**目标**：ops 不必登服务器改提示词；补额度有明确口径。

#### 1. 提示词管理（决策门）

现有 `prompt-store.ts` 明确"不提供 HTTP 管理端点"。建议折中：**只读 + 激活**，内容创建仍走 CLI。

- [ ] `[D]` 决策：A) 只读+激活（推荐）；B) 保留 CLI 并从菜单移除"提示词管理"。
- [ ] `[B]` 若 A：`GET /api/admin/prompts`（key、active 版本、chars、updatedAt）、`GET /api/admin/prompts/:key/versions`（版本、note、actor、createdAt、body 解密）、`POST /api/admin/prompts/:key/activate`（version；写审计；调用 `activateSegment` 清缓存）。
- [ ] `[B]` 权限 `prompt:read` / `prompt:write`；**不新增自由文本编辑**；激活也要审计。
- [ ] `[F]` `PromptsPage`：key 列表 + 版本抽屉 + diff + 激活确认。
- [ ] `[T]` 测试：白名单外 key 404、激活切换 is_active、审计、缓存失效。
- [ ] 若 B：仅删菜单/路由/权限展示，工作量 0.5 天。

#### 2. 补额度（决策门）

- [ ] `[D]` 决策：只改 plan（当前行为）或 `quota_grants`（推荐若确有补偿需求）。
- [ ] `[D]` 若做：`quota_grants(id,user_id,book_id,day,chapters,reason,created_by,expires_at,created_at)`；`quotas.generatedToday` 合并 grants；`db-verify`/测试同步。
- [ ] `[B]` `POST /api/admin/users/:id/quota-grants`（`user:write`）+ 审计；用户详情返回剩余额度。
- [ ] `[F]` 用户详情"补额度"弹窗（book/day/chapters/reason）。
- [ ] `[T]` 测试：额度叠加、过期、并发、审计。

#### 验收

- 提示词：ops 能查看/切换版本，不能在线改正文；所有激活有审计。
- 补额度：若批准，客服可补偿且不影响 `PLAN_LIMITS` 单一事实源。

---

### M6 看板/反馈/线索（P2，5–7 天）

#### 1. 数据看板

- [ ] `[B]` `GET /api/admin/dashboard?from&to`：用户总数/新增、书/章/字数、订单与收入（paid/fulfilled，按 `paid_at` 去重）、任务积压/失败、审核拦截、反馈/线索待处理；**收入/金额卡片仅 `billing:read` 可见**，其余角色只返回数量类指标。
- [ ] `[D]` 必要索引；查询上限（日期范围默认 30 天，最大 365 天）。
- [ ] `[F]` 卡片 + 趋势图（复用 `Chart.tsx`；若 M0 已删除则 M6 按需恢复 echarts）；空态/加载态。
- [ ] `[T]` 测试：聚合口径与 `orders`/`jobs` 一致；权限 `dashboard:view`。

#### 2. 质量反馈

- [ ] `[D]` `feedback` 增 `status`（open/resolved/ignored）、`handled_by`、`handled_at`、`resolution`；迁移/测试同步。
- [ ] `[B]` `GET /api/admin/feedback`（status/chapterId/userId/from/to）+ `PATCH /api/admin/feedback/:id`（状态/备注；审计）。
- [ ] `[F]` `FeedbackPage`：列表 + 详情 + 状态操作。
- [ ] `[T]` 测试：状态机、权限 `feedback:read/write`、审计。

#### 3. 企业线索

- [ ] `[D]` `leads` 增 `status`（new/contacted/converted/ignored）、`notes`；迁移/测试同步。
- [ ] `[B]` `GET /api/admin/leads`、`PATCH /api/admin/leads/:id`、`GET /api/admin/leads/export`（CSV；`lead:read`）。
- [ ] `[F]` `LeadsPage`：列表 + 状态/备注 + 导出。
- [ ] `[T]` 测试：导出不含多余 PII、状态流转、审计。

#### 验收

- 登录首屏有数据；support 能处理反馈/线索；导出可用。

---

### M7 工程收尾与验收（5–7 天）

- [ ] `[T]` 后端：每个新路由至少 1 组集成测试（真实 Express + 临时 SQLite）；权限矩阵覆盖 4 角色。
- [ ] `[T]` 前端：Vitest/RTL 覆盖登录、权限守卫、用户改方案、管理员创建、审计筛选、退款表单。
- [ ] `[T]` Playwright E2E：登录 → 用户改方案 → 审计可见 → 订单退款 → 强制下线。
- [ ] `[F]` 路由懒加载 + 代码分割；设首屏预算（建议单路由 JS ≤600KB 未压缩，gzip 后 ≤250KB）。
- [ ] `[F]` ErrorBoundary 已加；表格/表单补 `aria-label`/`role`；窄屏可用。
- [ ] `[F]` 移除死代码（`Chart.tsx` 若未用、echarts 若未用）；昵称契约已修。
- [ ] `[B/F]` `docs/admin-api.md` 与实际一致；权限/路由加防漂移测试或 codegen。
- [ ] `[B]` 安全复核：CSRF/Origin、限流、PII、审计完整性、must-change、重置/强制下线；依赖审计。
- [ ] `[D]` 部署/回滚 runbook；备份恢复演练（后台数据在 SaaS 库）。
- [ ] `[D]` 验收清单：10/10 模块、P0/P1 关闭、CI 绿、staging E2E、文档归档。

**退出标准**：所有菜单模块无 `PagePlaceholder`；P0/P1 无未关闭项；staging 完整走通；签字归档。

---

## 4. 排期（单人，已定）

| 周 | 阶段 | 周末交付 |
|---|---|---|
| 1 | M0 | staging 能登录；CI 绿；`/users` 为登录落点 |
| 2 | M1 | 审计页可用；强制改密、重置密码、强制下线生效 |
| 3 | M2 | finance 能看订单列表/详情；用户详情补到期 |
| 4 | M3 | 退款登记可追溯；对账筛选可用 |
| 5–6 | M4 | 审核日志、任务失败明细、单章重试可用 |
| 7 | M5 | 提示词决策落地；补额度（若批准） |
| 8 | M6 | 看板、反馈、线索可用 |
| 9 | M7 | E2E、拆包、安全复核、文档归档 |

**说明**：已选单人，不再展开双人并行方案；若后续加人，可在 M2/M3 或 M4a/M4b 插入并行，但不改变阶段顺序。**M4 是最大不确定项**（涉及审核日志补字段 + 任务重试），超期优先压缩 M5 的非决策项。

**依赖**：M0 → 全部；M2 → M3、M6 收入看板；M4 → M6 任务积压；M5 依赖产品决策；M7 最后。

---

## 5. 跨阶段工程约束

- **接口规范**：分页 `page/pageSize`（上限 100）；时间 ISO UTC；错误 `{error,message}`；列表 `{items,total,page,pageSize}`；写操作 `reason` 2–200 字。
- **审计**：每个写接口 `requirePermission` + `recordAudit` 同事务；`AuditInput.targetType` 扩展 `moderation/generation/chapter`。
- **PII/内容**：不返回章节正文；手机号仅 `user:read:pii`；订单不返回支付凭据；审核日志只返回哈希/分类。
- **迁移**：`db.ts` 轻量 ALTER + 更新 `scripts/db-verify.mjs` 表清单 + `db-tables.test.ts`；新表/列必须有测试。
- **契约先行**：每阶段更新 `docs/admin-api.md`；前端可先按契约做 mock，再接真实接口。
- **跨仓**：`novel-regulation` 独立仓 + `novel-saas` 后端；每个模块两个 PR（后端/前端），共享契约文档。
- **测试**：后端集成测试（真实 Express + 临时 SQLite）；前端关键组件/纯函数；M7 加 E2E。

---

## 6. 风险与决策点

| # | 决策/风险 | 建议默认 | 影响 |
|---|---|---|---|
| 1 | 部署拓扑（**已定**） | **子域** | 同域需改 base/basename/后端静态，+2 天且 origin 不隔离；不再执行 |
| 2 | 提示词是否开放 HTTP | **只读+激活**，内容仍走 CLI；或移除菜单 | 与现有"无 HTTP 管理端点"安全决策冲突，需复核 |
| 3 | 补额度 | 先决策；未批准则删除 M5 第 2 部分 | 新表 + 额度口径变更 |
| 4 | 退款：人工登记 vs 微信 API | **先人工登记**，API 后置 | 微信 API 需证书/回调/对账，单独 1–2 周 |
| 5 | 审核日志上下文 | 新数据补 `chapter_id/job_id`；旧数据无法回填 | 旧记录只能按用户/时间近似 |
| 6 | feedback/leads 状态流 | 先只读；状态机由产品确认 | 影响 M6 范围 |
| 7 | 跨仓协作 | 契约文档 + 两仓 PR | 契约漂移风险 |
| 8 | 人力（**已定**） | **单人 8–12 周** | 估算 ±30%；双人方案不再展开 |

---

## 7. 验收标准（整体）

- 10 个菜单模块全部有真实页面 + 后端接口，无 `PagePlaceholder`。
- 4 个角色（super_admin/ops/support/finance）都能完成其核心工作。
- P0：部署、审计、强制改密、重置/强制下线、订单只读全部关闭。
- P1：退款登记、审核/生成排障、提示词决策、补额度决策落地。
- CI 绿；后端集成测试 + 前端测试 + 关键 E2E 通过。
- staging 可按 runbook 部署/回滚；`docs/admin-api.md` 与实现一致。

---

## 8. 实施进度与相关文档（2026-10-30）

### 已完成（M0 代码侧 + M1–M7 代码侧）

- **M0 前端快修**：登录成功/已登录访问登录页都落 `/users`；`ProfileCard` 昵称上限 50→40；新增 `ErrorBoundary` 并包住 `<App />`。
- **M0 契约**：新增 [`admin-api.md`](admin-api.md)，覆盖现有 30 个 admin 端点、权限与错误码。
- **M1 审计可读**：`GET /api/admin/audit`（分页/过滤/`before/after` 解析）+ 索引；`AuditPage` 替换占位，支持查询与详情抽屉。
- **M1 强制改密**：`adminRouter` 全局拦截（放行 `/auth/me`、`/auth/logout`）；前端 `AdminLayout` 拉回 `/me`，axios 对 `403 must_change_password` 兜底。
- **M1 重置密码/强制下线**：`POST /admins/:id/reset-password`（一次性密码 + epoch+1 + 审计）、`POST /admins/:id/force-logout`（epoch+1 + 审计）；`AdminsTable` 增加操作与确认弹窗；`seed --force` 同步 bump epoch。
- **M2 订单只读**：`GET /admin/orders`（关键词/用户/状态/方案/时间/分页）+ `GET /admin/orders/:id`（订单 + 计费事件，不返回 `code_url`/payload）；`OrdersPage` 替换占位，详情抽屉可看事件时间线。
- **M2 用户详情补全**：用户详情返回 `planExpiresAt` 并展示；用户列表接入 `sort=createdAt|words|chapters`；用户详情增加“查看全部订单”（仅 `order:read` 角色可见）。
- **M3 退款登记**：`orders` 增 `refund_status/refund_amount_cents/refund_reason/refunded_at/refund_id` 与索引；`POST /admin/orders/:id/refund`（`order:write`，条件更新幂等，写 `refund.recorded` 事件 + `order.refund.record` 审计）；订单页支持退款状态筛选、详情与登记弹窗。
- **M4 审核日志**：`moderation_logs` 增 `chapter_id/job_id` 与索引；`assertContentAllowed` 支持上下文，章节改稿/章节生成/canon 任务已接线；`GET /admin/moderation` + `ModerationPage`，只返回哈希/分类，不返回原文。
- **M4 生成排障**：`GET /admin/jobs` / `:id`（失败明细）、`POST /admin/jobs/:id/retry`（仅 failed 的 volume/chapter，按 chapterIndex 去重后复用 `enqueueChapter`）；`GenerationPage` 支持筛选/详情/重试；`generation:write` 授予 ops。
- **M5 提示词**：`GET /admin/prompts`、`GET /admin/prompts/:key`、`POST /admin/prompts/:key/activate`；`PromptsPage` 可看版本/代码默认值并切换激活版本；正文仍只走 CLI，激活写 `prompt.activate` 审计。
- **M5 补额度**：新增 `quota_grants` 表与索引；`quotaFor` 合并当日授予；`POST /admin/users/:id/quota-grants`（`user:write`，今日增量、审计）；用户详情返回 `bookList`（每本书今日额度），前端“补额度”弹窗。
- **M6 看板**：`GET /admin/dashboard` 聚合用户/书/章/字数/订单/任务/审核/反馈/线索与按日序列；收入仅 `billing:read` 返回；`DashboardPage` 卡片 + 趋势图。
- **M6 反馈/线索**：`feedback` 增处理状态/结论/处理人，`leads` 增状态/备注；新增列表/更新接口与审计；`FeedbackPage`、`LeadsPage`（含 CSV 导出与公式注入转义）。
- **M7 拆包**：业务页全部 `React.lazy`，`AdminLayout` 内 `Suspense`；Vite `manualChunks` 拆出 react/antd/echarts。首屏 gzip 从约 745 kB 降到约 382 kB，ECharts 仅在看板按需加载。
- **M7 复核**：安全/性能/剩余缺口记录在 [`admin-m7-hardening-2026-10-31.md`](admin-m7-hardening-2026-10-31.md)；`PagePlaceholder` 已无引用。
- **测试**：M1 4 个 + M2 5 个 + M3 3 个 + M4 5 个 + M5 3 个 + M6 4 个集成用例；后端全量 **60 文件 / 460 用例通过**。

### 待完成（M0 部署/工程，按用户要求暂缓）

- [ ] 子域 `admin.<domain>` 的 DNS、Caddy、compose 挂载、`ADMIN_ORIGIN`。
- [ ] `novel-regulation` git 初始化、CI、ESLint/Prettier、Vitest/RTL 基线。
- [ ] staging 登录冒烟与部署/回滚 runbook。
- [ ] 前端 Vitest/RTL 与 Playwright E2E（M0 测试基线未引入，本次未擅自加依赖）。
- [ ] `vendor-antd` 966KB / `vendor-echarts` 1,035KB 仍超 Vite 提示线；ECharts 已按需，antd 可后续按组件优化。

### 验证结果

- `apps/api` `tsc --noEmit`：0 error。
- 后端测试：60 files / 460 tests passed。
- `novel-regulation` `tsc --noEmit`：0 error。
- 前端构建：`index` 71.30 kB（gzip 26.94）、`vendor-react` 161.59 kB（52.68）、`vendor-antd` 966.26 kB（302.69）、`vendor-echarts` 1,034.91 kB（343.41，按需）、业务页 4.40–11.44 kB。

### 相关文档

- 评审依据：[`admin-review-2026-10-30.md`](admin-review-2026-10-30.md)
- 后端总 backlog：[`backlog.md`](backlog.md)（B1–B4/B8）
- API 契约：[`admin-api.md`](admin-api.md)
- M7 收尾记录：[`admin-m7-hardening-2026-10-31.md`](admin-m7-hardening-2026-10-31.md)

**下一步**：M0 部署/CI（按用户要求暂缓），以及前端 E2E/测试基线；功能开发已收口。