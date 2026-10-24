# 可观测性（Sentry + 结构化日志）

> 目标：线上异常 60 秒内定位到 `requestId` 与版本；支付、审核、邮件、任务积压都有告警；
> 不采集正文、prompt、Key、Cookie 等敏感数据。
> 代码：`apps/api/src/observability.ts`、`apps/web/src/lib/sentry.ts`、`logger.ts`、`ErrorBoundary.tsx`。

---

## 1. 后端

初始化顺序（`createApp()`）：

1. `initObservability()` 在路由之前执行，未配置 `SENTRY_DSN` 时全部 no-op。
2. `setupSentryErrorHandler(app)` 挂载在 404 之后、统一错误中间件之前。
3. 统一错误中间件对 5xx 调 `captureException`，并写 `logger.error('unhandled_error')`；
   4xx 只写 `warn`，避免污染告警。

采集字段：

| 字段 | 来源 |
| --- | --- |
| `requestId` | `requestLogger` 生成，写入 Sentry tag 与响应头 `X-Request-Id` |
| `release` | `SENTRY_RELEASE` / `APP_RELEASE`，建议用提交 SHA |
| `environment` | `NODE_ENV` |
| `service` | 固定 `molan-api` |

每条 JSON 日志包含 `service/env/release`，可直接按 release 过滤。

## 2. 前端

- `main.tsx` 调 `initSentry()`，`VITE_SENTRY_DSN` 为空时完全不初始化。
- `ErrorBoundary` 捕获渲染异常并 `captureException`，页面给出刷新兜底，不白屏。
- 前端只上报错误与堆栈；`beforeSend` 删除 `request`，`beforeBreadcrumb` 丢弃含
  `prompt/content/authorization/cookie/apikey/token` 的面包屑。

## 3. 脱敏策略

硬性规则：

- `sendDefaultPii=false`（默认），不采集 IP、Cookie、请求体。
- `beforeSend` 删除 `request.data`、`request.cookies`、`request.headers`、`request.query_string`。
- `extra` 中 key 命中 `prompt|content|body|authorization|cookie|key` 的字段置为 `[redacted]`；
  超长字符串截断到 200 字符。
- 面包屑命中敏感词直接丢弃，最多保留 30 条。
- 支付模块只记录订单号、状态码与截断后的上游报文，不记录私钥、APIv3 密钥、二维码内容。
- 审核模块只记录分类与文本哈希，不记录原文。

单测覆盖：`apps/api/src/observability.test.ts`、前端 `scrubEvent`（如新增用例需保持同步）。

## 4. 定时任务监控（Sentry Cron）

`withMonitor(slug, task)` 在未启用 Sentry 时直接执行任务，不改变业务语义。

| Slug | 周期 | 任务 |
| --- | --- | --- |
| `draft-cleanup` | 每小时 | 清理 24 小时未处理的失败草稿 |
| `mail-worker` | 15 秒 | 发件箱重试 |
| `billing-orders` | 5 分钟 | 关单 + 微信主动查单补偿 |
| `expire-plans` | 每小时 | 付费方案到期降级 |
| `db-optimize` | 每天 | `PRAGMA optimize` |

在 Sentry 控制台为每个 slug 配置「超过 N 个周期未上报」告警。

## 5. 告警规则（建议值）

| 规则 | 条件 | 级别 |
| --- | --- | --- |
| 错误率 | 5 分钟内 5xx > 1% | P1 |
| 延迟 | API p95 > 2s 持续 5 分钟 | P1 |
| 支付回调失败 | `wechat_notify_bad_signature` / `billing_reconcile_failed` 出现 | P0 |
| 支付差异 | `billing-reconcile` 退出码非 0 | P0 |
| 审核降级 | `moderation_degraded` 5 分钟内 > 10 次 | P2 |
| 邮件积压 | `/api/health` 的 `mailBacklog` > 50 或 `mailOldestMinutes` > 10 | P2 |
| 任务积压 | `jobsBacklog` > 50 | P2 |
| 数据库 | `db:metrics` 退出码非 0 | P1 |

## 6. 健康检查

`GET /api/health` 返回：

```json
{
  "ok": true,
  "release": "abc1234",
  "checks": {
    "db": "ok",
    "jobsBacklog": 0,
    "moderation": "keyword",
    "sentry": "on",
    "mail": "smtp",
    "mailBacklog": 0,
    "mailOldestMinutes": null
  }
}
```

不返回凭据、收件人、密钥或任何用户内容。

## 7. 数据出境与合规

- Sentry 使用 SaaS 时需法务确认数据出境与留存期限；默认不采集正文与 PII。
- 若无法出境，备选方案为境内自建 Sentry（同一 DSN 协议，代码无需改动）。
- 采样：错误 100%，事务 10%（`SENTRY_TRACES_SAMPLE_RATE` 可调）。
- 日志与事件留存与审核日志分离，审核日志留存 ≥ 180 天，见 `docs/compliance.md`。

## 8. 值班排查路径

1. 从用户反馈拿到 `X-Request-Id`。
2. Sentry 按 tag `requestId` 搜索事件；没有则查 `docker compose logs api` 中同 ID 的 `http_request`。
3. 按 `release` 确认版本，按 `route` 定位模块。
4. 支付问题再看 `billing_events` 与 `npm run billing:reconcile`；邮件问题看 `/api/health` 的积压字段。
