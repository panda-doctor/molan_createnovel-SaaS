# 订阅与支付（微信 Native）

> 目标：创作者 / 工作室方案可自助购买，支付成功后立即升级；回调幂等、可对账、可降级。
> 代码位置：`apps/api/src/billing/`（价目表、微信 API v3、履约、运维任务）与 `apps/api/src/routes/billing.ts`。

---

## 1. 方案与价格

价格只有一个事实源：`apps/api/src/billing/plans.ts`。

| 方案 | 月付 | 3 个月 | 12 个月 |
| --- | --- | --- | --- |
| 创作者 creator | ¥39 | ¥105 | ¥358 |
| 工作室 studio | ¥199 | ¥537 | ¥1790 |

- 前端只提交 `plan` 与 `months`，**不提交金额**；服务端按价目表计价，篡改金额无效。
- 到期时间计算：`max(现在, 当前到期时间) + 月数`，续费不浪费未到期部分。
- 付费方案到期后给 **3 天宽限**，之后降级为 `trial`；已有书籍仍可阅读、改稿、导出。

---

## 2. 环境变量

| 变量 | 说明 | 必需 |
| --- | --- | --- |
| `WECHAT_APP_ID` | 公众号/小程序 AppID（与商户号绑定） | 是 |
| `WECHAT_MCH_ID` | 微信支付商户号 | 是 |
| `WECHAT_MCH_SERIAL_NO` | 商户 API 证书序列号 | 是 |
| `WECHAT_MCH_PRIVATE_KEY` | 商户 API 私钥 PEM（`\n` 可直接写成转义） | 是 |
| `WECHAT_PLATFORM_PUBLIC_KEY` | 微信支付平台公钥 PEM（用于回调验签） | 是 |
| `WECHAT_API_V3_KEY` | APIv3 密钥（32 字节，用于回调解密） | 是 |
| `WECHAT_NOTIFY_URL` | 公网可访问的回调地址，如 `https://example.com/api/billing/wechat/notify` | 是 |
| `PAYMENT_MOCK` | 仅本地/测试：`1` 时允许模拟支付。生产环境强制关闭 | 否 |

> 未配置齐微信参数时，`POST /billing/orders` 返回 503，前端提示「联系管理员手动开通」。
> 后台手动开通：`UPDATE users SET plan='creator', plan_expires_at='2027-01-01T00:00:00.000Z' WHERE email=?`。

---

## 3. 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/billing/plans` | 价目表 + 当前方案 + 到期时间 + 通道状态 |
| POST | `/api/billing/orders` | 下单，body `{ plan, months }`，返回订单与 `codeUrl` |
| GET | `/api/billing/orders` | 最近 20 笔订单 |
| GET | `/api/billing/orders/:id` | 单笔订单（前端 2 秒轮询） |
| POST | `/api/billing/wechat/notify` | 微信回调，**不经过会话鉴权**，靠签名验证 |
| POST | `/api/billing/orders/:id/mock-pay` | 仅本地/测试，模拟支付成功 |

下单约束：

- 同一用户只保留一个 `created` 订单，新下单会把旧单置为 `cancelled`。
- 订单有效期 15 分钟，与微信 `time_expire` 一致。
- 二维码链接 `code_url` 由微信返回，前端本地渲染二维码，不经过第三方图片服务。

---

## 4. 状态机与幂等

```text
created ──支付成功──> paid ──同一事务──> fulfilled
   │
   ├── 超时（15 分钟）──> expired
   ├── 用户重新下单 ────> cancelled
   └── 渠道关单（查单）──> cancelled
```

- 履约闸门是条件更新：`UPDATE orders SET status='paid' WHERE id=? AND status='created'`，
  只有拿到 `changes=1` 的请求能继续升级方案；重复回调直接返回 `already=true`。
- 金额校验：回调金额必须等于订单金额，否则拒绝履约并写 `billing_events.amount_mismatch`。
- 回调验签使用**原始请求体**（`app.ts` 中 `express.json({ verify })` 保存 `rawBody`），
  时间戳容差 5 分钟；验签失败返回 401 且订单状态不变。
- 履约与到期时间更新在同一个 `BEGIN IMMEDIATE` 事务中，避免并发写导致时长叠加。
- 履约成功后写 `billing_events`，并投递支付收据邮件（失败只影响邮件，不影响履约）。

---

## 5. 定时任务

`apps/api/src/billing/maintenance.ts`，随 API 进程启动（单实例部署，共享同一个 SQLite 连接）：

| 周期 | 任务 | 说明 |
| --- | --- | --- |
| 5 分钟 | 关单 + 主动查单 | 关闭过期 `created` 订单；对最近 24 小时订单查微信，`SUCCESS` 则复用幂等履约，`CLOSED/REVOKED/PAYERROR` 则本地取消 |
| 1 小时 | 到期降级 | 付费方案过期超过 3 天降为 `trial`，写 `billing_events.plan_expired` |

两个任务都通过 `withMonitor` 上报 Sentry Cron（`billing-orders` / `expire-plans`），未配置 DSN 时为 no-op。

---

## 6. 对账

```bash
# 最近 24 小时
npm run billing:reconcile

# 指定窗口与库路径
node scripts/billing-reconcile.mjs --hours 72 --db .data/novel.db
```

脚本只读，不修改数据库，输出：

- `[DIFF]` 微信已支付但本地未履约、金额不一致、渠道已关单但本地待支付；
- `[ERROR]` 查单失败（网络/证书问题）；
- 汇总：检查笔数、差异笔数、失败笔数。

退出码：`0` 无差异；`1` 存在差异或查询失败（可直接接 CI/值班告警），并在配置 `SENTRY_DSN` 时上报事件。
未配置商户参数时跳过并退出 `0`。

> API 进程每 5 分钟会自动补偿一次；脚本用于巡检与月度核对，发现差异应先看 `billing_events` 再人工处理。

---

## 7. 证书与密钥轮换

微信商户 API 证书有效期 5 年，平台证书会定期更换：

1. 在商户平台申请新证书，下载 `apiclient_cert.pem` / `apiclient_key.pem`。
2. 更新 `WECHAT_MCH_SERIAL_NO` 与 `WECHAT_MCH_PRIVATE_KEY`（保持 PEM 完整，含首尾行）。
3. 平台公钥变更时同步更新 `WECHAT_PLATFORM_PUBLIC_KEY`。
4. 重启 API（单实例，重启窗口内回调会失败，微信会重试；也可先查单补偿）。
5. 观察 `/api/health` 与 Sentry：下单失败、回调验签失败都会告警。
6. 旧私钥在确认新证书可用后再销毁，密钥不得进入仓库、日志或镜像层。

---

## 8. 退款

当前为人工流程（不提供用户自助退款）：

1. 在微信商户平台按 `out_trade_no` 发起退款。
2. 在后台订单页登记退款（`POST /api/admin/orders/:id/refund`），记录金额/理由/退款单号；该接口只登记，不调用微信退款 API。
3. 如需同步降级，人工调整 `users.plan` / `plan_expires_at` 并写说明。
4. 退款成功后不要直接删除订单行，保留 `billing_events` 以便对账。
5. 后续迭代再补微信退款 API 与自动降级。

---

## 9. 故障处置

| 现象 | 排查 | 处置 |
| --- | --- | --- |
| 下单返回 `wechat_error` | 看日志 `wechat_order_failed`（只记录状态码与截断报文） | 检查证书序列号、私钥、AppID 与商户号是否匹配；确认 IP 白名单 |
| 回调 401 | `wechat_notify_bad_signature` | 检查平台公钥与 `WECHAT_NOTIFY_URL` 是否被网关改写请求体 |
| 用户已付款但未升级 | `npm run billing:reconcile`；查 `orders` 与 `billing_events` | 5 分钟内自动查单补偿；仍失败则用 `fulfillOrder` 的服务端流程人工补单，禁止直接改 `users.plan` 跳过审计 |
| 重复加时长 | 查 `billing_events.fulfilled` 是否多条 | 正常不应出现；条件更新保证只履约一次，出现即视为缺陷，回滚订单并修正到期时间 |
| 到期未降级 | 看 `plans_expired` 日志与 Sentry Cron | 定时任务异常会告警；可直接调用 `expirePlans()` 对应脚本兜底 |

---

## 10. 安全约束

- 金额、方案、时长只从服务端价目表读取，客户端参数不参与计价。
- 私钥、APIv3 密钥只从环境变量读取，不落库、不进日志、不回显。
- 回调验签使用原始字节，不允许用重新序列化的 JSON 验签。
- `PAYMENT_MOCK` 在 `NODE_ENV=production` 下恒为 false，模拟支付接口返回 404。
- 订单表不存储用户银行卡、身份证等支付敏感信息，只保存微信交易号与金额。
