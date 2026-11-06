# 管理后台 M7 工程收尾（2026-10-31）

> **范围**：只做 M7 代码侧收尾，**不改 M0**（子域部署、Git、CI、Caddy、`ADMIN_ORIGIN` 均保持原状）。
> **结论**：路由拆包完成，后台 10/10 模块可用；前端自动化测试/Playwright E2E 未引入，作为明确缺口记录。

## 1. 性能：路由级拆包

### 改前

- 单 JS：`index-_CR2laOP.js` **2,308.63 kB（gzip 745.22 kB）**
- ECharts 全量进入主包，登录即下载图表库。

### 改后

| 产物 | 大小 | gzip | 加载时机 |
|---|---|---|---|
| `index-C2_HpYDq.js` | 71.30 kB | 26.94 kB | 首屏 |
| `vendor-react-BYxcOnyL.js` | 161.59 kB | 52.68 kB | 首屏 |
| `vendor-antd-CgZmkE3f.js` | 966.26 kB | 302.69 kB | 首屏 |
| `vendor-echarts-Bb6yjXMn.js` | 1,034.91 kB | 343.41 kB | **仅看板页按需** |
| 业务页 chunk | 4.40–11.44 kB | 2.06–4.81 kB | 路由访问时 |

- 首屏 gzip 约 **382 kB**（index + react + antd），比改前 745 kB 降约 **49%**；ECharts 不再首屏加载。
- 实现：
  - `src/router/routes.tsx` 所有业务页改 `React.lazy`。
  - `AdminLayout` 在 `<Outlet />` 外包 `Suspense`，切页时保留侧边栏/顶栏，只显示内容区 loading。
  - `vite.config.ts` 增加 `manualChunks`：`vendor-react` / `vendor-antd` / `vendor-echarts`。
- 仍有的警告：`vendor-antd` 966KB、`vendor-echarts` 1,035KB 超过 Vite 500KB 提示线；前者是首屏依赖，后者已按需，不再阻塞登录。

## 2. 代码清理

- 所有菜单页已替换真实页面，`PagePlaceholder` 不再被任何文件引用（构建 tree-shaking 不产物）。
- `Chart.tsx` 仅被看板使用，保留；ECharts 已独立 chunk。
- `ErrorBoundary` 仍在 `<App />` 外层，路由懒加载失败会落到错误边界。

## 3. 验证

- `apps/api` `tsc --noEmit`：0 error。
- 后端全量：**60 文件 / 460 用例通过**（本次 M7 未改后端）。
- `novel-regulation` `tsc --noEmit`：0 error。
- 前端构建：成功，产物见上表。

## 4. 安全复核清单

### 已具备

- 管理员 Cookie：`HttpOnly` + `SameSite=Lax` + 生产 `Secure`，8h TTL；每请求查库校验 `status` 与 `session_epoch`。
- 首登强制改密：业务接口全局 403，仅放行 `/auth/me`、`/auth/logout`。
- 权限：每个 admin 路由 `requirePermission`；菜单/路由仅展示层。
- 审计：用户方案/状态、管理员、退款、提示词激活、任务重试、反馈、线索等写操作均写 `admin_audit_logs`，关键写同事务。
- PII：手机号仅 `user:read:pii`；财务无 PII；订单不返回 `code_url`/支付凭据/回调原文。
- 提示词：后台**无 HTTP 写入**，只能激活历史版本；激活写审计并清缓存。
- CSV：BOM + 公式注入前缀（`= + - @`）。
- 登录限流；管理员会话与 C 端用户会话隔离。

### 仍缺（不属本次代码改动）

- 无 CSP、无显式 Origin/CSRF token（依赖 SameSite=Lax + JSON）；建议部署层加 CSP/Origin 规则。
- 无 MFA/SSO。
- 管理端读接口无独立限流。
- 依赖审计未做（`pnpm audit`）。
- 任务队列仍是单进程内存实现，多实例部署前需外置。
- 前端无 Vitest/RTL/Playwright：M0 测试基线被明确跳过，本次不擅自引入依赖。

## 5. 仍待完成（按用户要求暂缓 M0）

- 子域 `admin.<domain>` + Caddy + compose + `ADMIN_ORIGIN`。
- `novel-regulation` Git 初始化、CI、ESLint/Prettier/测试基线。
- staging 部署与回滚 runbook、真实浏览器冒烟。
- 前端 E2E 与视觉回归。

## 6. 验收结论

- **10/10 模块**：用户、管理员、审计、订单、审核、生成、提示词、看板、反馈、线索。
- P0/P1 功能编码完成；M0 部署与 M7 自动化测试是剩余主要工作。
- 生产上线前必须补：M0 部署、staging 冒烟、前端 E2E（至少登录/改方案/退款/审计四条旅程）。