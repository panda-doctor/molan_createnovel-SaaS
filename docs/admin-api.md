# 管理后台 API 契约（2026-10-30）

> 基线：`novel-saas` @ M1 完成后。所有路径以 `/api/admin` 开头。
> 会话：HttpOnly Cookie `molan_admin_sid`，8 小时；`SameSite=Lax`；管理员与 C 端用户会话互相隔离。
> 权限：每个接口先要求管理员会话，再校验权限码；写操作与审计同事务。

## 0. 通用约定

- 分页：`page`（默认 1）、`pageSize`（默认 20，上限 100）；响应 `{ items, total, page, pageSize }`。
- 时间：ISO 8601 UTC 字符串（如 `2026-10-30T12:00:00.000Z`）。
- 错误：`{ "error": "code", "message": "中文提示" }`。
- 写操作涉及用户/管理员变更时，`reason` 通常要求 2–200 字；重置密码/强制下线的 `reason` 可选。
- 首登待改密：`must_change_password=1` 的管理员只能访问 `GET/PATCH /auth/me` 与 `POST /auth/logout`；其余业务接口返回 `403 {"error":"must_change_password"}`。

## 1. 认证与个人中心

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/auth/login` | 公开 | body `{email,password}`；成功设置 Cookie，返回 `{profile,permissions,menus}` |
| POST | `/auth/logout` | 公开 | 前移 `session_epoch`，旧 Cookie 立即失效 |
| GET | `/auth/me` | 登录 | 返回 `{profile,permissions,menus}`；首登待改密时仍可访问 |
| PATCH | `/auth/me` | 登录 | body `{name?,currentPassword?,newPassword?}`；改密需 `currentPassword`，成功后前移 epoch 并换发 Cookie |

## 2. 用户管理

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/users` | `user:read` | 过滤 `q`、`plan`、`status`、`sort`（`createdAt/words/chapters`）、分页 |
| GET | `/users/:id` | `user:read` | 详情含 `trialEndsAt`、`planExpiresAt`、最近 5 笔订单与 `bookList`（每本书今日额度）；手机号需 `user:read:pii`，否则脱敏 |
| POST | `/users` | `user:write` | body `{email,name,phone?,password,plan,status,reason}`；写入加密密码、试用期与审计 `user.create`；不代用户同意协议 |
| PATCH | `/users/:id` | `user:write` | body `{name?,phone?,plan?,status?,reason}`；改资料写 `user.profile.change`，改方案/状态分别写审计；手机号需 `user:read:pii` |
| DELETE | `/users/:id` | `user:write` | body `{confirmEmail,reason}`；要求邮箱逐字确认，存在订单或排队/运行中任务时 409；成功写 `user.delete` 并清理无级联外键的数据 |
| POST | `/users/:id/quota-grants` | `user:write` | body `{bookId,chapters,reason}`；只给**今日**增量补额度，审计 `user.quota.grant` |

### 2.1 数据边界（2026-11-17）

- 用户管理只读写 `users.account_kind='customer'` 的客户，读路径统一走 `customer_users` 视图。
- `account_kind='super'` 的内部超级账号不进入列表/搜索/详情，也不能被改方案、停用、删除、补额度；相关请求按 `404 not_found` 处理。
- `admin_users` 是后台管理员表，与 C 端 `users` 独立；同一邮箱可分别存在于两域，密码、状态、角色互不同步，用户管理不展示管理员身份。
- `users` 字段管理边界：

| 字段 | 用户管理 |
|---|---|
| `id` / `email` / `created_at` | 只读 |
| `name` / `phone` / `plan` / `status` | 可编辑（phone 需 `user:read:pii`） |
| `trial_ends_at` / `plan_expires_at` | 新建时派生 / 只读 |
| `password_hash` / `session_epoch` / `unlimited` / `account_kind` | 永不返回、不可编辑 |
| `email_verified_at` / `terms_accepted_at` | 不暴露编辑 |

超级账号由 `scripts/internal-account.mjs` 管理（`grant/revoke/show/reset-password`），不提供后台 UI。

## 3. 管理员管理

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/admins` | `admin:manage` | 列表 |
| POST | `/admins` | `admin:manage` | body `{email,name,role,password?}`；省略密码时返回一次性 `initialPassword` |
| PATCH | `/admins/:id` | `admin:manage` | body `{role?,status?,reason}`；不能操作自己 |
| POST | `/admins/:id/reset-password` | `admin:manage` | body `{reason?}`；生成 16 位初始密码、`must_change_password=1`、`session_epoch+1`；响应只返回一次 `initialPassword` |
| POST | `/admins/:id/force-logout` | `admin:manage` | body `{reason?}`；只前移 `session_epoch`，密码不变 |

## 4. 审计日志（只读）

`GET /audit`，权限 `audit:read`（当前仅 super_admin）。

查询参数：

- `page` / `pageSize`
- `adminId`：操作者 ID
- `action`：动作码，如 `user.plan.change`、`admin.password.reset`
- `targetType`：`user/order/prompt/feedback/lead/admin/system/moderation/generation/chapter`
- `targetId`：对象 ID
- `from` / `to`：按 `created_at` 过滤的 ISO 时间

响应：

```json
{
  "items": [{
    "id": "audit-id",
    "adminId": "adm-root",
    "adminEmail": "root@molan.app",
    "action": "user.plan.change",
    "targetType": "user",
    "targetId": "u-alice",
    "before": { "plan": "trial" },
    "after": { "plan": "creator" },
    "reason": "用户升级",
    "ip": "127.0.0.1",
    "ua": "Mozilla/5.0",
    "createdAt": "2026-10-30T12:00:00.000Z"
  }],
  "total": 1,
  "page": 1,
  "pageSize": 20
}
```

只读，不提供 PATCH/DELETE。

## 5. 订单与账务（只读 + 人工退款）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/orders` | `order:read` | 过滤 `q`（订单号/交易号/邮箱/姓名）、`userId`、`status`、`refundStatus`、`plan`、`from`、`to`、分页 |
| GET | `/orders/:id` | `order:read` | 订单 + `billing_events` 事件；不返回 `code_url`、回调原文或支付凭据 |
| POST | `/orders/:id/refund` | `order:write` | 人工登记退款：body `{amountCents,reason,refundId?}`；只登记，不调用微信退款 API |

状态：`created/paid/fulfilled/cancelled/expired`；退款状态：`none/requested/refunded/failed`。列表字段新增 `refundStatus/refundAmountCents/refundReason/refundedAt/refundId`。

退款规则：仅 `paid/fulfilled` 可登记；金额 ≤ 实付；重复提交返回 409；写 `billing_events(event='refund.recorded')` 与 `order.refund.record` 审计；不自动降级用户方案。

可读角色：super_admin、support、finance；ops 无 `order:read`。可退款角色：super_admin、finance（`order:write`），support 只读。

## 6. 审核日志（只读）

`GET /moderation`，权限 `moderation:read`（super_admin / ops）。

过滤：`userId`、`scene`、`provider`、`decision`（pass/review/block）、`degraded`（true/false）、`chapterId`、`jobId`、`from`、`to`、分页。

返回：`id/userId/userEmail/chapterId/jobId/scene/provider/decision/categories/textHash/latencyMs/degraded/createdAt`。**不返回被审核原文/prompt**；`chapterId/jobId` 是 M4 起新写入的上下文，历史记录为 NULL。

## 7. 生成任务排障

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/jobs` | `generation:read` | 过滤 `q`（任务 ID/邮箱/书名）、`status`、`type`、`bookId`、`userId`、`from`、`to`、分页 |
| GET | `/jobs/:id` | `generation:read` | 任务详情 + 失败明细 `failures[]` |
| POST | `/jobs/:id/retry` | `generation:write` | 仅 failed 的 volume/chapter 任务；按 `chapterIndex` 去重后重新入队 |

重试规则：canon 任务返回 400；非 failed 返回 409；无章节失败明细返回 409。重试复用 `enqueueChapter`（保留配额/调度/幂等），写 `job.retry` 审计，已成功章节不重跑。

## 8. 提示词管理（只读 + 激活）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/prompts` | `prompt:read` | 白名单段列表：激活版本、字符数、版本数、最后更新 |
| GET | `/prompts/:key` | `prompt:read` | 版本历史（含解密正文）+ 代码默认值；白名单外 404 |
| POST | `/prompts/:key/activate` | `prompt:write` | body `{version,reason?}`；只切换激活版本，写 `prompt.activate` 审计 |

**不提供 HTTP 写入/编辑**：提示词正文仍由 `scripts/prompt.ts`（CLI）写入并过审；后台只做查看与版本切换。激活会清 60s 覆盖缓存。

## 9. 数据看板

`GET /dashboard`，权限 `dashboard:view`（全部角色）。

过滤：`from` / `to`（`YYYY-MM-DD` 或 ISO）；默认近 30 天，最长 365 天。

返回 `range`、`totals`（用户/新增/书/章/字数/待复核/订单/已支付/任务排队运行失败/审核拦截/待处理反馈/新线索）与按日 `series`。**收入与金额类字段仅 `billing:read` 返回**（super_admin、finance）；其余角色只返回数量。

## 10. 质量反馈

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/feedback` | `feedback:read` | 过滤 `status`（open/resolved/ignored）、`verdict`、`userId`、`chapterId`、`q`、时间、分页 |
| PATCH | `/feedback/:id` | `feedback:write` | body `{status,resolution?,reason}`；非 open 状态必须填 resolution；写 `feedback.update` 审计 |

## 11. 企业线索

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/leads` | `lead:read` | 过滤 `status`（new/contacted/converted/ignored）、`source`、`q`、时间、分页 |
| PATCH | `/leads/:id` | `lead:write` | body `{status?,notes?,reason}`；写 `lead.update` 审计 |
| GET | `/leads/export` | `lead:read` | 按当前过滤导出 CSV（BOM；`=+-@` 开头做公式注入转义） |

## 12. 权限码与角色

权限码以 `apps/api/src/admin/permissions.ts` 为准（18 个）。角色：

- `super_admin`：全部权限，含 `audit:read`、`admin:manage`。
- `ops`：用户写、提示词、审核、生成、反馈、线索；无 `audit:read`、`admin:manage`。
- `support`：用户只读、订单只读、反馈、线索；无 PII。
- `finance`：用户只读（无 PII）、订单读写、`billing:read`；无 `audit:read`。

前端路由与按钮只做展示层拦截，最终以服务端 `requirePermission` 为准。

## 13. 已实现（M1–M6）

- `GET /api/admin/audit` + 索引（`admin_id,created_at`、`action,created_at`）。
- `POST /api/admin/admins/:id/reset-password`。
- `POST /api/admin/admins/:id/force-logout`。
- 全局 `must_change_password` 业务接口拦截。
- `admin/seed.ts --force` 重置密码时同步 `session_epoch+1`。
- `GET /api/admin/orders`、`GET /api/admin/orders/:id`（只读，事件不含 payload）。
- `POST /api/admin/orders/:id/refund`（人工登记，含退款字段、计费事件与审计）。
- `GET /api/admin/moderation`（只读，含章节/任务上下文，不返回原文）。
- `GET /api/admin/jobs`、`GET /api/admin/jobs/:id`、`POST /api/admin/jobs/:id/retry`（失败章节重试）。
- `GET /api/admin/prompts`、`GET /api/admin/prompts/:key`、`POST /api/admin/prompts/:key/activate`（只读+激活）。
- `POST /api/admin/users/:id/quota-grants`（今日增量补额度，`quota_grants` 合并计算）。
- `GET /api/admin/dashboard`（聚合；收入仅 `billing:read`）。
- `GET /api/admin/feedback`、`PATCH /api/admin/feedback/:id`（处理状态 + 审计）。
- `GET /api/admin/leads`、`PATCH /api/admin/leads/:id`、`GET /api/admin/leads/export`（CSV 防公式注入）。
- 用户详情返回 `planExpiresAt` 与 `bookList`（含今日额度）；用户列表支持按注册时间/字数/章数排序。

## 14. 待补（后续阶段）

- M7 工程收尾：前端测试/E2E、路由拆包、安全复核、部署 runbook。
- 微信退款 API 与退款后自动降级（M3 之后单独立项）。
- 审核申诉台（B6，需产品决策）。