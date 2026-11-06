# 墨阑项目完善实施计划

> **版本**：2026-11-05  
> **状态**：P0-A 已实现（2026-11-05）；其余方案设计完成，尚未修改。  
> **适用仓库**：`D:\Project\n8n_novel\novel-saas`  
> **使用方式**：按里程碑顺序推进；每完成一项，把 `[ ]` 改为 `[x]`，并记录验证结果。

---

## 0. 结论先行

现有项目已经具备完整的创作闭环：

```text
建书 → canon → 分卷/章节生成 → QC/审稿 → 有界重写
→ 三栏改稿台 → 版本回滚 → 导出 → 订阅/订单
→ 10 个后台模块 → 备份/对账
```

**当前不缺“创作功能”，缺的是产品化能力：**

1. 真实模型验证；
2. 多厂商 API Key；
3. 上线部署与 E2E；
4. 成本/用量透明；
5. 失败恢复可观测；
6. 退款与审核申诉闭环。

本计划只做这些“让用户敢付钱、敢长期写”的能力，不继续堆生成功能。

### 明确不做

- 多 Agent 自主编排；
- 团队协作/席位；
- 暗色模式、i18n、短信验证、移动端；
- AI 封面、音频、社区、灵感广场；
- Postgres 迁移、Redis/外置队列；
- 在 P0 阶段并行开发 P2 留存功能。

---

## 1. 实施原则

1. **先验证，再扩功能**：没有真实模型数据，不做预算、模型对比等依赖成本的功能。
2. **每个任务都有验收标准和回归测试**，不只加页面。
3. **数据库只做加法**：新增列/表，不做破坏性迁移；旧数据必须可用。
4. **安全边界优先**：用户不能输入任意厂商地址；Key 明文不出现在接口、日志、审计。
5. **单项可回滚**：每项功能独立提交，失败可单独回退。
6. **M0 外部任务与代码任务并行**：服务器、备案、支付资质不阻塞代码开发，但阻塞正式上线。

---

## 2. 里程碑总览

| 里程碑 | 内容 | 依赖 | 估算（单人） | 完成标志 |
|---|---|---|---|---|
| M1 可验证 | 多厂商 Key + token 采集 + 真实模型跑 1 卷 | 真实 Key | 3–5 人日 | 有质量/耗时/成本报告 |
| M2 可回归 | E2E + 失败看门狗 + 成本页面 | M1 | 4–6 人日 | 一条命令跑通旅程 |
| M3 可上线 | 部署、admin 子域、备份、监控、SMTP、微信 | M2 + 外部资质 | 3–5 人日 + 等待 | 公网可收费 |
| M4 可运营 | 退款/申诉、模型对比、预算、投稿模板、漏斗 | M3 + 真实用户 | 按项 2–5 人日 | 有付费与留存数据 |

**建议先做 M1；M1 完成前不要开始 P2。**

---

## 3. P0-A：多厂商 API Key

### 3.1 目标

用户可选择预置厂商和模型，不再只能绑定 DeepSeek；旧 DeepSeek 用户零改动。

### 3.2 预置厂商目录

新增 `apps/api/src/llm-providers.ts`，首批内置：

| id | 厂商 | 接入地址 | 默认模型 | 建议模型 |
|---|---|---|---|---|
| `deepseek` | DeepSeek | `https://api.deepseek.com` | `deepseek-chat` | `deepseek-chat`、`deepseek-reasoner` |
| `siliconflow` | 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-72B-Instruct` | `Qwen/Qwen2.5-72B-Instruct`、`deepseek-ai/DeepSeek-V3` |
| `moonshot` | 月之暗面 | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` | `moonshot-v1-8k`、`moonshot-v1-32k` |
| `zhipu` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` | `glm-4-flash`、`glm-4-plus` |
| `dashscope` | 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | `qwen-plus`、`qwen-max` |

规则：

- 所有厂商走 Chat Completions 兼容协议 `/chat/completions`。
- 厂商地址由服务端维护，**不接受用户输入 Base URL**，避免 SSRF。
- 模型名为建议值，允许用户自由输入；只校验长度和字符集。
- `DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL` 保留，仅覆盖 DeepSeek 默认值。
- 新增厂商 = 在 `llm-providers.ts` 增加一个对象；不需要数据库迁移。

### 3.3 数据库

`api_keys` 增加：

```sql
provider TEXT NOT NULL DEFAULT 'deepseek'
model    TEXT
```

- 旧行自动视为 `deepseek`。
- `model` 为空时使用厂商默认模型。
- 不新增表；`scripts/db-verify.mjs` 不需要改表清单。

### 3.4 后端接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/credentials/providers` | 登录后可读的厂商目录；不返回 Key/Cipher/内网地址 |
| PUT | `/api/credentials` | body `{ key?, provider?, model? }` |
| POST | `/api/credentials/test` | 按已保存厂商/模型测试连接 |
| GET | `/api/auth/me` | 增加 `keyProvider/keyProviderLabel/keyModel` |

`PUT /credentials` 规则：

- 带 `key`：校验、加密、更新 `cipher/last4`，可切换厂商。
- 不带 `key` 且当前无 active Key：`400 key_required`。
- 不带 `key` 且切换厂商：`400 key_required_for_provider`。
- 不带 `key` 但只改模型/同厂商：允许。
- `provider` 省略：保留当前厂商；无当前行时默认 DeepSeek。
- `model` 省略：同厂商保留原模型；切厂商用新厂商默认模型。
- 未知厂商：`400 unknown_provider`。
- Key 格式：8–300 个非空白字符，不再强制 `sk-` 开头。
- 响应增加 `provider/model/keyRotated`；`keyMasked` 用厂商前缀 + `last4`。

### 3.5 LLM 调用链

- `apps/api/src/api-key.ts` 新增 `llmTargetFor(userId): { provider, model } | null`。
- `apps/api/src/llm.ts` 使用目标厂商 `baseUrl` 和模型；不再固定 DeepSeek。
- `apps/api/src/routes/credentials.ts` 新增 `POST /credentials/models`：用临时/已保存 Key 拉取厂商 `/models`，返回列表与推荐模型。
- `LlmResponse` 增加 `model`、`providerId`。
- 删除以下硬编码：
  - `apps/api/src/memory.ts` 的 `model: 'deepseek-chat'`；
  - `apps/api/src/generation.ts` 摘要调用的 `model: 'deepseek-chat'`；
  - `apps/api/src/routes/credentials.ts` 测试连接的固定地址/模型。
- `generation.ts` 的 `chapters.ai_model` 改为真实模型；`prompt-eval.ts` 的模型变量改用 `llmTargetFor`。
- `classifyLlmError` 的 5xx 判断泛化，不再只匹配 `DeepSeek 5xx`。

### 3.6 前端

修改：

- `apps/web/src/pages/Settings.tsx`
- `apps/web/src/lib/api.ts`
- `apps/web/src/lib/types.ts`
- `apps/web/src/pages/NewBook.tsx`（仅文案）

交互：

- 厂商下拉 + 只读接入地址 + 模型输入（datalist 建议）。
- 填入 Key 后失焦或点“获取模型”，自动拉取厂商模型列表并选中推荐模型；获取失败回退手动输入。
- 动态“获取 Key”链接。
- 已绑定卡片显示厂商、模型、掩码、更新时间。
- 支持只改模型不换 Key；切厂商必须填新 Key。
- 测试连接成功提示 `${providerLabel} 已接受该 Key`。
- 未绑定提示改为“API Key”，不再写死 DeepSeek。

### 3.7 测试与验收

- [x] 厂商目录/未知厂商/默认模型解析测试。
- [x] 旧行默认 DeepSeek 兼容测试。
- [x] Key-only 更新保留厂商；模型-only 更新成功。
- [x] 切厂商不带 Key 返回 `key_required_for_provider`。
- [x] 测试连接 mock 上游：断言 URL、模型、Authorization。
- [x] `callLlm` 使用所选厂商地址和模型，`llm_calls.model` 正确。
- [x] `/auth/me` 不返回明文 Key；日志无 Key。
- [x] 前端类型检查 + 构建通过。
- [x] 真实 API 连通性验证（用户侧，2026-11-06）。

**验收**：5 家国内厂商可选；旧 DeepSeek 用户无需重绑；任意 URL 入口不存在。

> **实施状态（2026-11-05 编码完成 / 2026-11-06 真实 API 验证通过）**：P0-A 已完成。新增 `llm-providers.ts`、`api_keys.provider/model`、`/credentials/providers`、`/credentials/models`、设置页厂商/模型选择与自动拉取模型；OpenAI/OpenRouter 已移除；后端 63 文件/475 用例、前端构建通过。用户已通过真实 API 验证测试连接与模型自动发现；厂商目录与安全边界见 [`docs/llm-providers.md`](docs/llm-providers.md)。

---

## 4. P0-B：真实模型联调

### 4.1 目标

用真实 Key 跑通一本样书的 1 卷，拿到质量、耗时、token、成本、失败模式数据，替代 mock 结论。

### 4.2 前置条件

- P0-A 已完成。
- 至少一个真实 Key（建议 DeepSeek + 一个第二厂商）。
- 独立测试账号与测试库，不污染演示数据。
- 明确预算上限：先 1 卷、5–10 章。

### 4.3 工具

- [ ] `llm.ts` 记录 `provider`、prompt/completion tokens；无 usage 时按字符估算并标记 `estimated`（与 P1-A 一起做）。
- [ ] 新增 `scripts/model-report.mjs`：只读 SQLite，汇总指定 `bookId` 的：
  - 章节数、QC 通过率、`needs_review` 比例；
  - 重写轮数；
  - 平均/最慢单章耗时；
  - token 与估算费用；
  - 错误码分布。
- [ ] 新增 `docs/real-model-validation-YYYYMMDD.md`，记录结论；报告中不出现 Key。

### 4.4 执行步骤

1. 创建专用测试账号，绑定真实 Key，先点“测试连接”。
2. 创建固定主题的测试书，生成第 1 卷。
3. 记录生成成功率、`needs_review` 比例、平均/最慢耗时、重写次数、token/费用、错误码。
4. 用同一本书换第二厂商/模型各生成 1 章，比较质量、速度、成本。
5. 回写文档，决定默认推荐厂商/模型。

### 4.5 验收

- [ ] 至少 1 卷完整终态，无任务卡死。
- [ ] 有真实质量、耗时、成本、失败模式数据。
- [ ] 失败可归类到 `llm_auth` / `llm_rate_limit` / `llm_timeout` / `llm_upstream`。
- [ ] 报告不含 Key。

---

## 5. P0-C：E2E 冒烟

### 5.1 现状

- `scripts/smoke.mjs`：API 级冒烟，不是浏览器。
- `scripts/shots.mjs` + `scripts/visual-diff.mjs`：截图/视觉比对，CI 未跑。
- root 已有 `playwright` 依赖，但没有 E2E 脚本。

### 5.2 方案

新增 `scripts/e2e.mjs`，使用 Playwright：

1. 使用临时 `DATABASE_PATH`，执行 `npm run seed`。
2. 构建 Web（API 会托管 `apps/web/dist`）。
3. 启动 API，浏览器流程：
   - 落地页 → 登录；
   - 设置页：厂商/模型选择、保存 Key、测试连接（测试环境 mock 上游或跳过）；
   - 建书 → 生成 1 章（无 Key 走 mock）→ 工作台保存；
   - 版本回滚 → 导出 TXT；
   - 升级弹窗 → `PAYMENT_MOCK=1` 模拟支付；
   - 后台：管理员登录 → 用户/订单/审计只读。
4. 失败时截图 + 收集 console error；退出码非 0。
5. CI 增加 E2E job，使用临时库、`NODE_ENV=test`、`PAYMENT_MOCK=1`，不访问外部模型/SMTP/微信/Sentry。

后台 E2E 先做“登录 + 10 个菜单可打开且无 4xx”，完整后台流程后续补。

### 5.3 验收

- [ ] 一条命令跑通完整 C 端旅程。
- [ ] CI 失败能定位到具体步骤，并保存截图。
- [ ] 浏览器 console 无未处理错误。
- [ ] 不依赖真实 Key/真实支付。

---

## 6. P0-D：M0 上线基线

### 6.1 目标

从“本机能跑”变成“公网可收费”。

### 6.2 拓扑

```text
https://<domain>          → C 端 Web + /api（API 托管 web dist）
https://admin.<domain>    → 管理后台静态站 + /api 反代同一 API
```

单机 Docker Compose：`api` + `caddy` + `admin`（或 Caddy 直接托管 admin dist）。

### 6.3 执行改动

- [ ] 新增 `deploy/Dockerfile.admin`，构建 `novel-regulation`。
- [ ] `deploy/docker-compose.yml` 增加 `admin` 服务或 admin 静态卷。
- [ ] `deploy/Caddyfile` 增加 `admin.<domain>`：静态资源 + `/api/*` 反代 API。
- [ ] `.env.example` / compose 增加 `ADMIN_ORIGIN=https://admin.<domain>`。
- [ ] `config.webOrigin` / `adminOrigin` 进入 CORS 白名单。
- [ ] CI 增加 admin 构建与类型检查。
- [ ] `docs/deploy.md` 增加 admin 子域步骤。

### 6.4 人工任务（并行）

按 `docs/manual-tasks.md`：

- [ ] M01–M06：服务器、域名、备案、防火墙、生产密钥、`.env`/Caddy。
- [ ] M07–M09：首次部署、HTTPS/health、真实 Key 联调。
- [ ] M10–M13：备份定时、恢复演练、监控告警、MASTER_KEY 预案。
- [ ] M14–M18：法务、备案号、审核标准、SMTP、微信商户。
- [ ] M19–M20：CI 确认、上线 7 日观察。

### 6.5 验收

- [ ] `https://<domain>/api/health` 200。
- [ ] `https://admin.<domain>` 可登录，`/api/admin/auth/me` 正常。
- [ ] 备份可恢复；告警能到人；小额真实支付成功。
- [ ] 8787 不对公网开放。

---

## 7. P1-A：成本与用量透明

### 7.1 数据

`llm_calls` 增加：

```sql
provider TEXT
prompt_tokens INTEGER
completion_tokens INTEGER
cost_micros INTEGER
usage_estimated INTEGER NOT NULL DEFAULT 0
```

- 从厂商响应 `usage` 读取真实 token；没有则按字符估算并标记。
- 新增 `apps/api/src/llm-pricing.ts`：按厂商/模型维护“每百万 token”价格，计算 `cost_micros`。
- mock 调用不计费。
- 价格表带版本号；页面标注“估算，最终以厂商账单为准”。

### 7.2 API

- `GET /api/me/usage?from&to`：总量、按书汇总。
- `GET /api/books/:id/usage`：按章汇总，返回 tokens、耗时、估算费用。
- 保留 `auth/me.usage` 兼容字段。

### 7.3 前端

- 设置页增加“近 30 天用量/费用”卡片。
- 书籍详情增加“成本”区块：总费用、最贵章节、按模型拆分。
- 未知模型不计算费用，只显示 token。

### 7.4 测试与验收

- [ ] usage 解析、价格计算、聚合接口单测。
- [ ] 旧数据无 token 时显示“暂无精确数据”，不伪造。
- [ ] 真实调用后 token/费用与厂商账单可核对。
- [ ] 前端类型检查 + 构建通过。

---

## 8. P1-B：失败恢复可观测

### 8.1 现状

`jobs` 已有 `error_code/failures`；后台有重试；用户侧缺少失败中心和卡死看门狗。

### 8.2 方案

- **看门狗**：启动时已有 `recoverStaleJobs`；增加定时检查（每 60s）：
  - `running` 且 `updated_at` 超过阈值（15 分钟）→ 标记 `failed`；
  - 释放 `generation_logs.reserved`；
  - 写 `interrupted/timeout` 错误码。
  - 阈值必须大于单章最长 LLM 超时。
- **用户重试**：`POST /api/jobs/:id/retry`（仅本人、仅 failed）：
  - canon 任务走 canon 入队；
  - volume/chapter 复用现有重试逻辑；
  - 按章节去重，不重复扣额度。
- **失败中心 UI**：
  - 新增 `/app/jobs` 或书籍详情“任务记录”区；
  - 展示时间、书/卷/章、状态、errorCode、失败原因、重试按钮；
  - 失败时显示“额度已释放”。
- **后台复用**：继续使用 `GenerationPage` 的重试，不重复实现。

### 8.3 测试与验收

- [ ] 模拟卡死任务能被自动收敛。
- [ ] 用户可一键重试失败章节。
- [ ] 重试不产生重复章节、不重复占额度。
- [ ] 失败原因对用户可读，不暴露上游完整报文。

---

## 9. P1-C：退款与审核申诉

### 9.1 退款（B5）

先拍板：

- **A 人工登记（现状）**：继续后台登记，不调用微信 API。
- **B 自动退款（推荐首笔真实订单后做）**：
  - 微信 API v3 退款 + `refundnotify` 回调。
  - `out_refund_no` 幂等；订单状态 `requested/refunded/failed`。
  - 全额退款按策略降级/延长；部分退款不自动降级。
  - 后台增加“发起退款”而非仅登记；财务权限。
  - 对账脚本增加退款差异。

### 9.2 审核申诉（B6）

- 新增 `moderation_appeals`：
  - `id/user_id/chapter_id/job_id/reason/status/reviewed_by/resolution/created_at/handled_at`
- 用户侧：审核阻断页/章节页“申诉”入口，只提交理由，不提交正文。
- 后台：申诉列表 + 状态流转 + 通知；只展示哈希/分类/上下文，不展示原文。
- 若不做，明确“继续走工单”，删除后续承诺。

### 9.3 验收

- [ ] 退款/申诉都有状态机、权限、审计、幂等。
- [ ] 用户能收到结果通知。
- [ ] 不新增原文留存。

---

## 10. P2：留存功能（真实用户后再做）

| 功能 | 最小设计 | 触发条件 |
|---|---|---|
| 模型/厂商对比 | 同一章用两个模型生成，记录 QC/耗时/费用，侧栏对比 | P0-A/P1-A 完成，有 20+ 活跃作者 |
| 按书/卷预算 | `books.budget_cents`，生成前估算，超预算警告/阻断 | 成本面板有真实数据 |
| 投稿格式模板 | `export_profiles`：平台、章节标题、分卷、文件名；TXT/DOCX 共用 | 有作者反馈投稿格式问题 |
| canon 锁定/局部重生成 | canon 字段级 `locked` 标记；只重算未锁定部分 | 出现“改一章后面全崩”工单 |
| 失败任务中心 | 已在 P1-B 完成，不重复 | — |
| 试用转付费漏斗 | 用现有 `events` + `orders` 做注册→绑定→建书→首章→导出→付费 | 上线后 2–4 周有样本 |

**这些功能不要在 P0 阶段并行开发。**

---

## 11. 统一验收命令

每个代码任务合并前执行：

```powershell
cd D:\Project\n8n_novel\novel-saas

# API 类型检查
node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json --noEmit

# 后端全量测试（Windows 沙箱下需完整访问权限）
node node_modules/vitest/vitest.mjs run --reporter=dot

# Web 类型检查 + 构建
npm run typecheck -w @novel/web
npm run build -w @novel/web
```

管理后台：

```powershell
cd D:\Project\n8n_novel\novel-regulation
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
npm run build
```

涉及数据库的改动必须额外跑：

```powershell
npm run db:verify
```

---

## 12. 合并前检查清单

- [ ] API/前端类型检查 0 error。
- [ ] 新增行为有单元或集成测试。
- [ ] 数据库迁移可重复执行，旧数据兼容。
- [ ] Key/密码/支付凭据不出现在日志、接口、审计。
- [ ] 金额、权限、审核相关改动有审计或脱敏检查。
- [ ] 文档更新：README、`.env.example`、相关 `docs/`。
- [ ] 变更可独立回滚，不依赖未合并的其他任务。

---

## 13. 风险与待拍板

| 事项 | 风险/选择 | 建议 |
|---|---|---|
| 真实模型预算 | BYO Key 仍可能产生较高费用 | 先 1 卷 5–10 章，设硬上限 |
| 厂商兼容性 | 部分厂商不支持 `response_format: json_object` | 只承诺 Chat Completions 兼容；失败显式报厂商错误 |
| 退款方式 | 人工登记 vs 微信 API 自动退款 | 首笔真实订单后再做自动退款 |
| 审核申诉 | 工单 vs 后台申诉台 | 有 3+ 真实申诉再做后台 |
| admin 部署 | 子域 vs 同域 `/admin` | 子域已定，需 `ADMIN_ORIGIN` 与 Caddy |
| 前端测试 | 无 Vitest/RTL 基线 | 先 E2E 覆盖关键旅程，再补单测 |
| M0 外部依赖 | 备案/商户资质不可控 | 代码任务并行，不等待 |

---

## 14. 下一步

**建议从 P0-A 开始：**

1. 建立 `llm-providers.ts` 与数据库迁移；
2. 改造 `credentials` / `auth/me`；
3. 改造 `llm.ts` 调用链；
4. 更新设置页；
5. 先跑 P0-A 测试，再进入 P0-B 真实模型联调。

完成 P0-A 后，本文件 §3 的验收项应全部勾选；再继续 §4。