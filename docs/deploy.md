# 生产部署手册（单机）

> 目标形态：一台 Linux 服务器，Docker Compose 起 `api` + `caddy` 两个容器，Caddy 自动签发 HTTPS，
> 书稿数据以 SQLite 文件形式落在宿主机 `deploy/data/novel.db`。
>
> 数据库选型说明：Postgres 迁移已暂缓（见 `postgres-migration.md`）。当前单机 SQLite 足以支撑
> 「1–3 本书/人、十级并发」的使用规模；出现多实例或高并发需求时再启迁移。

---

## 0. 前置条件

| 项目 | 要求 |
| --- | --- |
| 服务器 | 2 核 4G 起，Ubuntu 22.04+ / Debian 12+，磁盘 ≥ 20G |
| 软件 | Docker 24+、Docker Compose v2（`docker compose` 子命令） |
| 域名 | 已实名，A 记录指向服务器公网 IP；国内服务器需完成 ICP 备案 |
| 端口 | 仅开放 22 / 80 / 443；8787 不对公网开放 |
| 外部账号 | 国内模型厂商 API Key（用户自备）；SMTP 服务（可选，见第 6 节） |

---

## 1. 环境变量

在**项目根目录**创建 `.env`（不要提交仓库），compose 会自动读取：

```dotenv
NODE_ENV=production
WEB_ORIGIN=https://你的域名
SESSION_SECRET=<32 字节以上随机串>
MASTER_KEY=<32 字节 hex>
```

生成密钥（在服务器上执行）：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

执行两次，分别填给 `SESSION_SECRET` 与 `MASTER_KEY`。

| 变量 | 作用 | 注意 |
| --- | --- | --- |
| `SESSION_SECRET` | 会话 Cookie 的 HMAC 签名 | 轮换会使所有用户掉线，可接受 |
| `MASTER_KEY` | 加密用户 API Key 的主密钥（AES-256-GCM） | **轮换会导致已存 Key 无法解密**，必须走双密钥迁移，不可直接替换 |
| `WEB_ORIGIN` | CORS 白名单与邮件链接域名 | 必须与正式域名完全一致（含 https） |
| `DATABASE_PATH` | SQLite 文件路径 | 由 compose 固定为 `/app/.data/novel.db`，不要改成 `DATABASE_URL` |
| `MAIL_TRANSPORT` | `console`（默认）/ `smtp` / `memory`（测试） | 生产必须为 `smtp`；console 下验证/重置链接只写日志且不打印正文 |
| `MAIL_HOST` / `MAIL_PORT` / `MAIL_SECURE` / `MAIL_USER` / `MAIL_PASS` / `MAIL_FROM` | SMTP 连接与发件人 | 见第 6 节；凭据只注入环境变量 |
| `SENTRY_DSN` | 错误上报 | 留空时全部 no-op，不影响启动 |
| `SENTRY_TRACES_SAMPLE_RATE` / `SENTRY_RELEASE` | 事务采样率与版本号 | release 建议用提交 SHA |
| `MODERATION_PROVIDER` | `keyword`（默认）/ `aliyun` / `off` | 生产建议 `aliyun` 并保留关键词兜底 |
| `WECHAT_*` / `PAYMENT_MOCK` | 微信 Native 支付 | 未配置齐时下单 503；`PAYMENT_MOCK` 生产强制关闭，详见 `docs/billing.md` |

---

## 2. 首次部署

```bash
git clone <repo> /srv/novel-saas
cd /srv/novel-saas

cp .env.example .env          # 按第 1 节填写
vi deploy/Caddyfile           # 把 molan.example.com 换成真实域名

docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps
docker compose -f deploy/docker-compose.yml logs -f api
```

验收：

```bash
curl -fsS https://你的域名/api/health
# {"ok":true,...,"checks":{"db":"ok","jobsBacklog":0,"moderation":"keyword",
#  "sentry":"on","mail":"smtp","mailBacklog":0,"mailOldestMinutes":null}}
```

> 健康检查不返回任何密钥或收件人信息，只给出通道状态与积压量。

首次启动会自动建表并补列（`db.ts` 里的轻量迁移），**不要**手工执行 SQL。

---

## 3. 首次业务验收（5 分钟）

1. 打开首页 → 注册新账号 → 应收到「邮箱验证」提示（console 模式下链接在容器日志里）。
2. 登录 → 设置 → 绑定真实国内厂商 API Key → 点「测试连接」应为正常。
3. 建一本书 → 生成第 1 卷 1 章 → 工作台可编辑、可保存版本。
4. 导出 TXT，确认内容非空。
5. 首页留资表单提交一次，重复提交同一邮箱应返回「已登记」。

生产故障排查入口：每个响应都带 `X-Request-Id`，用它过滤 `docker compose logs api`。

---

## 4. 备份与恢复

书稿库是单文件，备份即快照（`VACUUM INTO`，运行中可执行）：

```bash
# 手动备份 → deploy/data/backups/novel-<时间戳>.db
docker compose -f deploy/docker-compose.yml exec api npm run db:backup

# 校验完整性（退出码 0 才算通过）
docker compose -f deploy/docker-compose.yml exec api npm run db:verify -- .data/backups/novel-xxx.db

# 恢复（会先把当前库另存为 .bak）
docker compose -f deploy/docker-compose.yml stop api
docker compose -f deploy/docker-compose.yml run --rm api npm run db:restore -- .data/backups/novel-xxx.db
docker compose -f deploy/docker-compose.yml start api
```

定时任务（宿主机 crontab）：

```cron
0 3 * * * cd /srv/novel-saas && docker compose -f deploy/docker-compose.yml exec -T api npm run db:backup >> /var/log/molan-backup.log 2>&1
0 4 * * * cd /srv/novel-saas && docker compose -f deploy/docker-compose.yml exec -T api npm run db:verify -- .data/backups/$(ls -t deploy/data/backups | head -1) >> /var/log/molan-backup.log 2>&1
```

保留策略默认 14 份，可用 `--keep 30` 调整。备份文件建议再同步到对象存储（异地副本）。

> 未演练过的备份不算备份：上线一周内至少做一次「恢复到临时目录并核对章节数」。

---

## 5. 日志与监控

- 容器日志：`docker compose logs -f api`，已配置 `json-file`，单文件 10MB × 3 轮转。
- 访问日志：每条请求输出 `http_request`（`requestId/service/env/release/method/path/status/durationMs/ip`），健康检查不记录。
- 健康探针：`GET /api/health`，数据库可用返回 200，否则 503；`checks` 含任务积压、审核、Sentry 与邮件通道状态。
- Sentry：配置 `SENTRY_DSN` 后自动开启，错误全采、事务 10% 采样；`requestId` 写入 tag，`release` 使用提交 SHA。
  告警建议：5 分钟错误率 > 1%、p95 > 2s、支付回调失败、审核降级、邮件积压 > 50。
- SQLite 巡检：`npm run db:metrics`（容器内 `docker compose exec api npm run db:metrics`），
  输出库大小 / WAL / 备份年龄 / 写锁 p95 / `SQLITE_BUSY` 比例 / 任务积压，超阈值退出码 1。
- 支付对账：`npm run billing:reconcile`，有差异退出码 1；建议每日 09:00 与每月 1 日各跑一次。

容器内定时巡检示例：

```cron
*/30 * * * * cd /srv/novel-saas && docker compose -f deploy/docker-compose.yml exec -T api npm run db:metrics >> /var/log/molan-metrics.log 2>&1
0 9 * * * cd /srv/novel-saas && docker compose -f deploy/docker-compose.yml exec -T api npm run billing:reconcile >> /var/log/molan-billing.log 2>&1
```

---

## 6. 邮件通道（生产必须配置）

SMTP 已实现，`mail_outbox` 入队即返回，worker 按 1 / 5 / 30 分钟指数退避重试，最多 5 次；相同 `dedupe_key` 只发一次。
SMTP 故障不会阻塞注册、生成或支付履约，邮件留在 outbox 等恢复。

```dotenv
MAIL_TRANSPORT=smtp
MAIL_HOST=smtp.example.com
MAIL_PORT=465
MAIL_SECURE=1
MAIL_USER=no-reply@example.com
MAIL_PASS=<授权码>
MAIL_FROM=墨阑 <no-reply@example.com>
```

域名侧必须完成：

1. 使用独立子域发信（如 `mail.example.com`），避免主域声誉受损。
2. 配置 SPF（`v=spf1 include:<服务商> ~all`）、DKIM（服务商提供的 TXT 记录）、DMARC（先 `p=none` 观察）。
3. 新域名/新 IP 先预热：每天几十封递增，避免一上线就群发。
4. 处理退信与投诉：硬退信地址加入抑制名单，投诉率超过 0.1% 立即停止发送排查。

验收：

- 注册后 60 秒内收到验证邮件，链接可用。
- 连续 20 封测试邮件送达率 ≥ 98%，且不进入垃圾箱。
- 停掉 SMTP 后注册仍返回 201，恢复后 outbox 在 5 分钟内补发。
- `/api/health` 的 `mail` 显示 `smtp`，`mailBacklog` 不持续增长。

> 支付收据邮件与任务完成邮件共用该通道；任务完成邮件尊重用户的 `email_notify_jobs` 开关，且只发给已验证邮箱。

---

## 7. 升级与回滚

```bash
git pull
docker compose -f deploy/docker-compose.yml up -d --build

# 回滚
git checkout <上一个 commit>
docker compose -f deploy/docker-compose.yml up -d --build
```

升级前先备份。`db.ts` 的迁移只做「加表/加列」，向后兼容；回滚镜像不会删数据。

---

## 8. 上线检查清单

- [ ] `.env` 已配置且未提交仓库，`SESSION_SECRET` / `MASTER_KEY` 非默认值
- [ ] `deploy/Caddyfile` 域名已替换，HTTPS 证书签发成功
- [ ] `curl /api/health` 返回 `checks.db = ok`
- [ ] 注册 → 绑定 Key → 生成 1 章 → 导出 全流程通过
- [ ] 备份 cron 已配置，且做过一次恢复演练
- [ ] 80/443 之外无对外端口，8787 仅本机可访问
- [ ] 监控拨测与告警接收人已设置
- [ ] 用户协议 / 隐私政策 / 内容规范页面可访问（`/terms`、`/privacy`、`/content-policy`）
