# novel-regulation 管理后台评审（2026-10-30）

> **评审对象**：`D:\Project\n8n_novel\novel-regulation`（墨阑管理后台，独立目录、无 git）
> **对照后端**：`novel-saas` @ `b3a8e5b`（main）
> **评审方式**：静态阅读 + 契约对照 + `tsc --noEmit` 实测；未启动浏览器/服务
> **结论标记**：**【已核验】**有文件/命令依据；**【推断】**由结构推导；**【未知】**仓库内无依据
> **边界**：只评审，不改 `novel-regulation` 或后端代码。
> **开发方案**：分阶段实施计划见 [`admin-development-plan-2026-10-30.md`](admin-development-plan-2026-10-30.md)。

---

## 0. 结论摘要

### 进度：阶段 1 完成；阶段 2 部分完成（用户管理已做，补额度/审计可见未做）；后续阶段未开始

| 指标 | 结果 |
|---|---|
| 源文件 | 56 个（React 18 + antd 5 + zustand + axios） |
| 类型检查 | `tsc --noEmit` **0 error**（strict，`noUnusedLocals`） |
| 菜单模块 | 10 个叶子；**2 个端到端可用**（用户、管理员），**8 个占位** |
| 后端供给 | admin 只有 **3 组 10 个端点**（auth 4 / users 3 / admins 3） |
| 后端测试 | 4 个 admin 测试文件、42 个测试声明（权限矩阵 + 集成） |
| 前端测试 / lint / CI | **均无** |
| 产物 | `dist` 已构建（单 JS 1.17MB），构建时间 2026-10-28 |

### 业务：内测够用，公开运营不够

- **够用的部分**：用户检索、详情、改方案、停用/启用；管理员创建、改角色、禁用；个人资料与改密。这套能力足以支撑"小规模内测 + 人工客服"。
- **不够的部分**：财务看不到订单/退款、运营看不到审核/生成排障、所有人看不到审计、提示词只能走 CLI、看板与线索/反馈是空页。
- **瓶颈在后端**：8 个占位模块**全部**没有对应 admin API；前端页面即使先写也接不上。下一阶段应**后端先行**。

### 最该先补的 5 项

1. **部署路径**：`ADMIN_ORIGIN`、Vite base、Router basename、compose/Caddy 都没定，当前代码假定"根路径 + 同源 `/api`"。
2. **审计可读**：审计只写不读，`AuditPage` 是占位；资金/权限变更无法追溯。
3. **强制改密**：`must_change_password` 只有前端提示，后端不拦截；初始密码可长期使用。
4. **管理员重置密码/强制下线**：超管遗忘密码只能改库/`seed --force`；无强制下线入口。
5. **订单/财务只读**：`finance` 角色存在、权限也发了，但没有订单页可用。

---

## 1. 模块矩阵（10 个菜单叶子）

| # | 模块 | 前端 | 后端 | 权限码 | 可用角色 | 状态 |
|---|---|---|---|---|---|---|
| 1 | 数据看板 | `PagePlaceholder` | 无聚合接口 | `dashboard:view` | 全部 | ⬜ 占位 |
| 2 | 用户管理 | 列表/详情/改方案/停用 | 3 个端点 | `user:read` / `user:write` / `user:read:pii` | super_admin、ops（写）、support/finance（只读） | ✅ 可用 |
| 3 | 订单与账务 | `PagePlaceholder` | 无 | `order:read` / `order:write` / `billing:read` | super_admin、support、finance | ⬜ 占位 |
| 4 | 提示词管理 | `PagePlaceholder` | 无 HTTP 端点（CLI only） | `prompt:read` / `prompt:write` | super_admin、ops | ⬜ 占位 |
| 5 | 审核日志 | `PagePlaceholder` | 无 | `moderation:read` | super_admin、ops | ⬜ 占位 |
| 6 | 生成日志 | `PagePlaceholder` | 无 | `generation:read` | super_admin、ops | ⬜ 占位 |
| 7 | 质量反馈 | `PagePlaceholder` | 无 | `feedback:read` / `feedback:write` | super_admin、ops、support | ⬜ 占位 |
| 8 | 企业线索 | `PagePlaceholder` | 无 | `lead:read` / `lead:write` | super_admin、ops、support | ⬜ 占位 |
| 9 | 审计日志 | `PagePlaceholder` | 只有写、无读接口 | `audit:read` | super_admin | ⬜ 占位 |
| 10 | 管理员管理 | 列表/创建/改角色/禁用 | 3 个端点 | `admin:manage` | super_admin | ✅ 可用 |

**跨模块已完成**：登录、会话引导、401 清理、布局/侧边菜单/面包屑、权限守卫、个人中心（改昵称/改密）、403/404。

**计数**：10 个菜单叶子 = 2 个可用 + 8 个占位；后端 10 个 admin 端点全部被前端调用；前端 10 条路由与后端菜单路径一一对应。

---

## 2. 角色能力矩阵（今天实际能做什么）

| 角色 | 能看到的菜单 | 今天能完成的工作 | 实际障碍 |
|---|---|---|---|
| **super_admin** | 全部 10 个 | 用户管理、管理员管理、改自己的资料/密码 | 其余 8 个模块都是占位；审计不可读 |
| **ops** | 看板、用户、提示词、审核、生成、反馈、线索（7 个） | 只有"用户管理"能真正操作 | 提示词/审核/生成/反馈/线索全是占位 |
| **support** | 看板、用户、订单、反馈、线索（5 个） | 只能查看用户 | 订单/反馈/线索占位，无法处理工单 |
| **finance** | 看板、用户、订单（3 个） | 只能查看用户（无 PII） | 订单页占位；`billing:read` 连菜单都没有 |

**已核验**：角色→权限映射在 `novel-saas/apps/api/src/admin/permissions.ts:45-69`；菜单目录与路径在 `admin/menu.ts:17-40`；前端路由在 `src/router/routes.tsx:20-39`。

**结论**：权限目录与菜单**跑在功能前面**。4 个角色里有 3 个（ops/support/finance）没有覆盖其核心职责的可用页面；只有 super_admin 的"用户 + 管理员"闭环完整。

**未被任何页面消费的权限**：`order:write`、`billing:read`、`prompt:write`、`feedback:write`、`lead:write`（【已核验】前端没有对应的可用按钮/页面，后端也没有对应路由）。

---

## 3. 业务匹配度

| 业务域 | 主要使用者 | 现状 | 缺什么 | 优先级 |
|---|---|---|---|---|
| 用户支持 | support / ops | 列表、详情、改方案、停用 | 详情不显示试用到期，也没有剩余额度字段；列表不支持按字数/章数排序（后端支持、前端没接） | P2 |
| 方案管理 | ops | 可改 `users.plan`，强制填 2–200 字理由并写审计 | "补额度"没有实现（`plan.md:27` 的承诺只完成一半） | P1 |
| 财务/订单 | finance | 用户详情里能看最近 5 笔订单 | 订单列表、订单详情、退款、对账入口全无 | P0（若近期收款） |
| 内容审核 | ops / support | 无 | 审核日志、人工复核、申诉记录（`compliance.md:79-84` 仍未产品化） | P1 |
| 提示词运营 | ops | 无 | 读/激活/回滚；当前只有 CLI（`scripts/prompt.ts`），与后台菜单承诺不一致 | P1（需决策） |
| 生成排障 | ops / support | 无 | 任务列表、失败原因、单章重试、SSE/日志查看 | P1 |
| 质量反馈 | ops / support | 无 | 反馈列表、状态流转、按章节定位 | P2 |
| 企业线索 | 运营/市场 | 无 | 线索列表、导出、状态 | P2 |
| 审计/合规 | super_admin / finance | 当前 admin 的写操作已落 `admin_audit_logs`，但**没有任何读接口/页面** | 审计查询、按操作者/对象/时间过滤、导出 | P0 |
| 数据看板 | 全员 | 空页 | 用户/书/章/收入/任务积压聚合 | P2 |
| 管理员生命周期 | super_admin | 创建、改角色、禁用、一次性初始密码 | 重置他人密码、强制下线（bump epoch）、MFA | P1 |
| 部署 | 运维 | 无 | `ADMIN_ORIGIN`、compose/Caddy、静态托管路径、构建流水线 | P0 |

### 分阶段判断

- **内测/小规模（当前）**：**基本够用**。【推断】用户支持与方案调整是最高频动作，已经闭环；财务/审核量小可走人工/SQL。
- **公开运营**：**不够**。【推断】客服看不到订单/审核/生成日志，运营改提示词要上服务器，合规无法查审计。
- **真实收款**：**明显不够**。【推断】finance 角色没有订单/退款页面，退款只能人工改库；审计不可读，资金变更无法自证。

---

## 4. 工程质量

### 做得好的地方

- **严格类型**：`strict` + `noUnusedLocals/noUnusedParameters`，实测 0 error。
- **契约基本对齐**：10 个端点逐一对照，响应字段与前端 `types/*` 一致（唯一例外见下）。
- **状态处理完整**：列表/详情都有 loading、error、空态、重试；请求用 `runAbortable` 取消重复请求。
- **权限双层**：路由 `RequirePermission` + 按钮级 `canWrite/canManage`；菜单由后端下发，前端不维护菜单表。
- **PII 处理克制**：手机号字段无权限时后端**整个键省略**，前端按"数据里有没有"决定列，而不是按前端权限写死；搜索也按 PII 权限收敛。
- **一次性密码**：创建管理员的初始密码只在创建响应出现一次，前端不写 localStorage/sessionStorage，关闭即丢。
- **自我保护**：UI 禁用"改自己/禁用自己"，后端也拒绝；角色/状态变更强制填理由并写审计。
- **会话**：启动 `GET /admin/auth/me` 恢复；401 清 store + 跳登录；登出、改密都 bump `session_epoch`。

### 风险与缺口

| 风险 | 证据 | 影响 |
|---|---|---|
| **无 git、无 CI、无测试、无 lint** | 目录无 `.git`/`.github`；`package.json` 只有 dev/build/typecheck；`src` 无测试文件 | 后台能改钱和权限，却没有回归网与回滚手段 |
| **昵称长度契约不一致** | 前端 `ProfileCard.tsx:76` 允许 50 字；后端 `routes/admin/auth.ts:113` 上限 40 字 | 41–50 字前端通过、后端 400 |
| **权限/路由四处重复** | 后端 `permissions.ts`、`menu.ts#ROUTE_PERMISSIONS`；前端 `types/permission.ts`、`routes.tsx` | 新增权限/菜单容易只改一处，出现"菜单可见但 403" |
| **无 ErrorBoundary / 无代码分割** | `routes.tsx` 全静态 import；无 `lazy`/`Suspense` | 单页渲染异常会白屏；dist 单 JS 1.17MB |
| **死代码** | `components/Chart.tsx` 只被自己引用；`echarts` 依赖未被页面使用 | 误导后续开发，增加依赖体积 |
| **强制改密只在 UI** | `InitialPasswordAlert.tsx` 只展示提示；后端 `requireAdmin` 不检查 `must_change_password` | 管理员可一直用初始密码操作所有接口 |
| **无重置密码/强制下线** | admin 路由只有创建/改角色/改状态；无 reset、无 bump 他人 epoch | 管理员离职/遗忘密码只能改库 |
| **列表能力缺口** | `AdminUserListQuery` 有 `sort`，`UsersPage` 未使用；详情未展示 `trialEndsAt` | 支持排查效率低 |
| **部署假设未落地** | `apiClient` 写死 `/api`；`vite.config` 无 `base`；`AppRouter` 无 `basename`；dist 资源路径 `/assets/...` | 只能根路径同源部署；子域/子路径都需要额外配置，当前会坏 |

---

## 5. 部署与可运维性

### 当前开发形态

- dev：`vite` 端口 **5174**，`/api` 代理到 `127.0.0.1:8787`（`vite.config.ts`）。
- 后端：admin 会话 Cookie `molan_admin_sid`、8 小时、`scope=admin`、每请求查库。

### 生产缺口

| 项 | 现状 | 需要 |
|---|---|---|
| `ADMIN_ORIGIN` | `.env.example`、`deploy/docker-compose.yml` 都没有 | 注入后台域名并加入 CORS 白名单 |
| 后台托管 | `novel-saas` compose 只有 api + caddy，无 admin 服务/静态目录 | 同域 `/admin` 或子域二选一 |
| 同域 `/admin` | Vite `base` 未设、Router `basename` 未设、后端 SPA fallback 只服务 C 端 web dist | 改构建 base、路由 basename、Caddy/静态托管 |
| 子域 | `apiClient` 的 `/api` 会打到后台自己的域名 | 反向代理 `/api` 到 API，或改成环境变量 API base |
| 构建流水线 | 无 CI、无 Dockerfile、无部署文档 | 至少一条可复现构建 + 冒烟 |
| 运营入口 | `seed:admin` 在 SaaS 侧；后台无"首次部署"说明 | 写 runbook：建首个超管、开审计、开 HTTPS |

**结论**：管理后台目前是"能本地跑、不能安全上线"的状态；部署决策未定之前，不应把它暴露到公网。

---

## 6. 优先级建议

### P0（在真实管理员使用前）

1. **定部署形态并落地**：`ADMIN_ORIGIN` + compose/Caddy + Vite base + Router basename + 同源/反代 `/api`。
2. **审计可读**：`GET /api/admin/audit`（分页/过滤）+ `AuditPage` 表格；资金与权限变更必须可追溯。
3. **强制改密**：后端在 `requireAdmin` 后拦截（除改密/登出外 403 `must_change_password`）；前端未改密时强制跳 `/me`。
4. **管理员重置密码/强制下线**：超管重置 + bump `session_epoch` + 一次性密码展示；离职场景必须有。
5. **订单只读**（若近期真实收款）：订单列表 + 状态 + 金额 + 用户，先只读，再做退款。

### P1（公开运营前）

6. **财务闭环**：订单详情、退款标记/人工流程、对账入口；让 `finance` 角色真正可用。
7. **内容与生成排障**：审核日志、任务/失败列表、单章重试；让 ops/support 能处理对应工单。
8. **提示词管理决策**：开放 HTTP + RBAC + 审计，或保留 CLI 并从菜单移除，二选一。
9. **补额度**：先定方案（只改 plan / `quota_grants`），再做 API + UI + 审计。
10. **用户详情补全**：试用到期、剩余额度、排序；减少客服查库。

### P2（体验与工程）

11. 看板聚合、反馈、线索。
12. git + CI + 前端测试（至少覆盖登录、权限、改方案、创建管理员）。
13. ErrorBoundary、路由级代码分割、移除 `Chart.tsx`/`echarts` 死代码。
14. 权限/路由契约 codegen 或单测防漂移。
15. 昵称长度等契约不一致修正。

---

## 7. 与 SaaS backlog 的对应

| 本评审项 | 对应 `docs/backlog.md` | 说明 |
|---|---|---|
| 补额度 | B1 | 方案未定，先决策 |
| 审计可读 | B2 | P0，后端无读接口 |
| 后台 7 个模块 | B3 | 订单优先；审计见 B2 |
| 后台部署 | B4 | P0，`ADMIN_ORIGIN`/compose/base |
| 账号一致性 | B8 | 改方案到期、强制改密、seed epoch |
| 真实模型联调 | B9 | 与本评审无关，但后台可承载结果查看 |

**建议**：保持 **B2（审计）先于 B3（订单/模块）**；不要因为订单更可见而插队。审计是合规与资金自证的前提，且后端改动小（一个只读接口 + 页面）；订单需要先定退款/对账流程。

---

## 8. 证据与限制

### 证据

- 前端：`src/router/routes.tsx`（10 路由/权限）、`src/pages/**`（2 个业务实页 + 8 个 `PagePlaceholder`，另有登录/个人中心/错误页）、`src/api/*`（10 端点）、`src/router/guards.tsx`、`src/store/authStore.ts`、`src/hooks/useBootstrapAuth.ts`。
- 后端：`novel-saas/apps/api/src/routes/admin/{auth,users,admins}.ts`、`admin/{permissions,menu,session,audit,seed}.ts`。
- 实测：`tsc --noEmit` 0；`src` 56 文件；`dist/assets/index-*.js` 1,171,103 bytes；无 `.git`/`.github`/测试/lint 配置。
- 后端 admin 测试：4 文件、42 个 `it/test` 声明。

### 限制

- `novel-regulation` 无 git，无法评估开发频率、历史与回滚能力。
- 未启动浏览器/服务做 UI 冒烟；"可用"依据是静态代码 + 后端集成测试，不是点击验证。
- "业务需要"从 SaaS 文档、角色、权限与方案推导；没有真实运营数据。
- 产品决策（提示词是否开放 HTTP、补额度方案、退款方式）未定；部署拓扑已于 2026-10-30 定为子域 `admin.<domain>`。

---

## 9. 一句话结论

**管理后台是"用户支持 + 管理员管理"的合格半成品：工程质量不错、契约基本对齐，但 10 个业务模块只完成 2 个；在公开运营/真实收款前，必须先补部署、审计、强制改密与财务只读，且这些工作应后端先行。**

> **2026-10-31 更新**：M1（审计读、强制改密、重置/强制下线）、M2（订单只读、用户详情补全）、M3（人工退款登记）、M4（审核日志、生成排障）、M5（提示词只读+激活、补额度）与 M6（看板/反馈/线索）已交付，10/10 菜单模块不再是占位；本报告的模块计数是评审时快照，最新进度见 [`admin-development-plan-2026-10-30.md`](admin-development-plan-2026-10-30.md) §8。