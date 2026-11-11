# 手动任务清单（生产化）

> **适用范围**：`novel-saas` 上线与运营中**必须由人操作**的事项。
>
> **与代码任务的边界**：
> - 凡能通过改代码、改配置、跑脚本完成的，都已在本轮自动化中完成，见 `README.md` →「生产化清单 → 已完成」。
> - 本清单**只收录**需要外部账号、真实服务器、真实资金/资质、法务判断或人工确认的步骤。
> - 每项都给出：操作内容 → 操作方式 → 完成标准 → 依赖。完成一项就把状态改为 `☑` 并补日期。
>
> **优先级**：P0 阻塞上线 ｜ P1 上线前应完成 ｜ P2 上线后迭代

---

## 进度总览

| 阶段 | 编号 | 任务 | 优先级 | 依赖 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 0 资源 | M01 | 服务器采购与初始化 | P0 | — | ☐ |
| 0 资源 | M02 | 域名注册与 A 记录解析 | P0 | M01 | ☐ |
| 0 资源 | M03 | ICP 备案（中国大陆服务器） | P0 | M01、M02 | ☐ |
| 0 资源 | M04 | 安全组 / 防火墙收敛 | P0 | M01 | ☐ |
| 1 配置 | M05 | 生成并保管生产密钥 | P0 | M01 | ☐ |
| 1 配置 | M06 | 填写 `.env` 与 Caddyfile 域名 | P0 | M02、M05 | ☐ |
| 2 上线 | M07 | 首次部署 | P0 | M04、M06 | ☐ |
| 2 上线 | M08 | 部署后冒烟（HTTPS / health） | P0 | M07 | ☐ |
| 2 上线 | M09 | 真实国内厂商 API Key 联调（VER-01） | P0 | M08 + 你的 Key | ☐ |
| 3 运维 | M10 | 备份定时任务 | P1 | M08 | ☐ |
| 3 运维 | M11 | 备份恢复演练 | P1 | M10 | ☐ |
| 3 运维 | M12 | 监控拨测与告警 | P1 | M08 | ☐ |
| 3 运维 | M13 | MASTER_KEY 保管与轮换预案 | P1 | M05 | ☐ |
| 4 合规 | M14 | 法务文本审阅与定稿 | P1 | 页面模板已就绪 | ☐ |
| 4 合规 | M15 | 备案号 / 运营主体信息上页面 | P1 | M03、M14 | ☐ |
| 4 合规 | M16 | 内容审核标准确认 | P2 | 审核代码已完成 | ☐ |
| 5 商业 | M17 | SMTP 服务申请与通道接入 | P1 | 代码已完成（SMTP + outbox） | ☐ |
| 5 商业 | M18 | 支付商户资质与渠道接入 | P2 | 代码已完成（微信 Native） | ☐ |
| 6 验收 | M19 | GitHub Actions 结果确认 | P1 | CI 已推送 | ☐ |
| 6 验收 | M20 | 上线后 7 日观察 | P1 | M07 | ☐ |

---

## 阶段 0：资源准备

### M01 服务器采购与初始化

**操作内容**：购买一台 2C4G 起的 Linux 服务器，安装 Docker 与 Compose 插件，设置时区。

**操作方式**

```bash
# 以 Ubuntu 22.04 为例
sudo apt update && sudo apt install -y docker.io docker-compose-plugin
sudo systemctl enable --now docker
sudo timedatectl set-timezone Asia/Shanghai
sudo usermod -aG docker $USER   # 重新登录生效
git clone <repo> /srv/novel-saas && cd /srv/novel-saas
```

**完成标准**：`docker run --rm hello-world` 成功；`docker compose version` 输出 v2.x；`date` 显示 CST。

**依赖**：无。**预计**：30 分钟。

---

### M02 域名注册与 A 记录解析

**操作内容**：注册域名，把 A 记录指向服务器公网 IP（Caddy 需要 80/443 可达才能签发证书）。

**操作方式**：域名商控制台新增 `A @ → <服务器 IP>`；如需 `www` 再加一条 CNAME 到主域名。

**完成标准**：`dig +short 你的域名` 返回服务器 IP；`nslookup 你的域名 8.8.8.8` 结果一致。DNS 生效通常 10 分钟–24 小时。

**依赖**：M01。**预计**：20 分钟 + 等待。

---

### M03 ICP 备案（仅中国大陆服务器）

**操作内容**：在服务器所在云厂商提交首次备案，填写主体、域名与负责人信息，按提示完成核验。

**操作方式**：云厂商控制台 → 备案 → 新增网站。备案期间域名解析指向大陆服务器会被拦截，需等备案通过。

**完成标准**：备案号下发（如 `京ICP备xxxxxxxx号`），工信部官网可查询。

**依赖**：M01、M02。**预计**：7–20 个工作日（**这是最长的外部等待项，建议第一时间启动**）。

> 若服务器在境外，可跳过本项，但需注意访问速度与当地合规要求。

---

### M04 安全组 / 防火墙收敛

**操作内容**：仅放行 22 / 80 / 443，关闭其余入站；确认 8787 不对公网暴露。

**操作方式**

```bash
sudo ufw default deny incoming
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
sudo ufw enable

# 在本地验证（应超时/拒绝）
curl -m 3 http://<服务器公网 IP>:8787/api/health || echo "8787 已正确封闭"
```

**完成标准**：`nmap -Pn -p 1-10000 <服务器 IP>` 只看到 22/80/443 开放；8787 从公网不可达。

**依赖**：M01。**预计**：10 分钟。

---

## 阶段 1：配置

### M05 生成并保管生产密钥

**操作内容**：生成 `SESSION_SECRET` 与 `MASTER_KEY`，存入密码管理器（1Password / Bitwarden / 公司保险柜），不要写进仓库或聊天记录。

**操作方式**

```bash
# 执行两次，分别作为 SESSION_SECRET 和 MASTER_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

**完成标准**：两个值各 64 位十六进制；已存入密码管理器并标注所属环境（生产）；确认不存在于任何提交过的文件里（`git log -S` 查一次）。

**依赖**：M01。**预计**：5 分钟。

> `MASTER_KEY` 用于解密用户绑定的 API Key。**丢失或随意更换会导致所有用户的 Key 无法解密**，只能让用户重新绑定。

---

### M06 填写 `.env` 与 Caddyfile 域名

**操作内容**：在服务器 `/srv/novel-saas/.env` 填写环境变量；把 `deploy/Caddyfile` 的占位域名换成真实域名。

**操作方式**

```bash
cd /srv/novel-saas
cp .env.example .env
vi .env          # NODE_ENV=production / WEB_ORIGIN=https://你的域名 / SESSION_SECRET / MASTER_KEY
vi deploy/Caddyfile   # 替换 molan.example.com → 你的域名
chmod 600 .env
```

**完成标准**：`.env` 四项齐全且 `WEB_ORIGIN` 与域名完全一致（含 `https://`）；`grep molan.example.com deploy/Caddyfile` 无输出。

**依赖**：M02、M05。**预计**：10 分钟。

---

## 阶段 2：上线

### M07 首次部署

**操作内容**：构建并启动 `api` 与 `caddy` 两个容器。

**操作方式**

```bash
cd /srv/novel-saas
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml ps
docker compose -f deploy/docker-compose.yml logs -f api
```

**完成标准**：两个服务状态 `running`；日志无 `assertSecureConfig` 报错（该报错说明密钥仍是默认值）；`deploy/data/novel.db` 已生成。

**依赖**：M04、M06。**预计**：15 分钟（首次拉镜像较慢）。

---

### M08 部署后冒烟（HTTPS / health）

**操作内容**：确认证书签发、健康检查、注册登录可用。

**操作方式**

```bash
curl -fsS https://你的域名/api/health
curl -I https://你的域名/            # 200，且 Strict-Transport-Security 存在
```

浏览器再走一遍：注册 → 登录 → 进工作台。

**完成标准**：`health` 返回 `checks.db = ok`；证书有效（浏览器无警告）；注册后 `Set-Cookie` 带 `HttpOnly; Secure; SameSite=Lax`。

**依赖**：M07。**预计**：10 分钟。

---

### M09 真实国内厂商 API Key 联调（VER-01）

**操作内容**：用你本人的国内厂商 API Key（DeepSeek/硅基流动/月之暗面/智谱/百炼之一）走一次真实生成，替代当前的演示稿，确认质量与耗时。

**操作方式**

1. 登录 → 设置 → 绑定 Key → 点「测试连接」，应返回延迟毫秒数。
2. 新建一本书 → 生成第 1 卷 1 章 → 等待完成。
3. 打开工作台，检查正文是否非模板内容；看板确认 `llm_calls` 计数增长。

**完成标准**：生成成功且正文不是演示稿；单章耗时与费用在可接受范围（记录到本文件，并回写 `docs/backlog.md` B9 的状态）；若失败，把 `X-Request-Id` 与日志片段留档。

**依赖**：M08 + 你的 DeepSeek 账号。**预计**：30 分钟。

> 注意：代码不支持 `DEEPSEEK_API_KEY` 环境变量注入，必须通过界面绑定（Key 以密文存库）。

---

## 阶段 3：运维

### M10 备份定时任务

**操作内容**：配置每日自动备份与完整性校验。

**操作方式**

```bash
crontab -e
# 追加两行
0 3 * * * cd /srv/novel-saas && docker compose -f deploy/docker-compose.yml exec -T api npm run db:backup >> /var/log/molan-backup.log 2>&1
30 3 * * * cd /srv/novel-saas && docker compose -f deploy/docker-compose.yml exec -T api npm run db:verify -- .data/backups/$(ls -t deploy/data/backups | head -1) >> /var/log/molan-backup.log 2>&1
```

**完成标准**：次日检查 `deploy/data/backups/` 新增文件；`/var/log/molan-backup.log` 含「校验通过」且无 error；默认保留 14 份。

**依赖**：M08。**预计**：15 分钟。

---

### M11 备份恢复演练

**操作内容**：把最新备份恢复到一个临时目录，核对数据条数，确认流程可用。

**操作方式**

```bash
cd /srv/novel-saas
cp deploy/data/backups/novel-<最新>.db /tmp/restore-test.db
DATABASE_PATH=/tmp/restore-test.db npm run db:verify -- /tmp/restore-test.db
```

**完成标准**：校验通过；`users / books / chapters` 行数与生产一致（用 `npm run db:verify` 输出对照）；演练记录补在本文件末尾。

**依赖**：M10。**预计**：15 分钟。

---

### M12 监控拨测与告警

**操作内容**：对 `/api/health` 配置 1 分钟拨测，连续 2 次失败告警到手机/群。

**操作方式**：用云厂商拨测、UptimeRobot、Better Stack 任选其一；告警渠道用短信/企业微信/邮件。

**完成标准**：手动 `docker compose stop api` 后 3 分钟内收到告警；恢复后收到恢复通知。

**依赖**：M08。**预计**：20 分钟。

---

### M13 MASTER_KEY 保管与轮换预案

**操作内容**：把 `MASTER_KEY` 纳入密钥管理流程，并写下轮换预案（当前代码只支持单密钥，轮换需双密钥过渡，属后续开发）。

**操作方式**：密码管理器建立条目 + 备份到离线介质；记录「若密钥泄露：停服 → 通知用户重绑 Key → 更换密钥」。

**完成标准**：至少两人可取得密钥（避免单点）；预案文档入库（可追加到 `docs/deploy.md`）。

**依赖**：M05。**预计**：15 分钟。

---

## 阶段 4：合规

### M14 法务文本审阅与定稿

**操作内容**：审阅 `/terms`、`/privacy`、`/content-policy` 三页模板，补充运营主体、联系方式、争议管辖等真实信息。

**操作方式**：导出 `apps/web/src/pages/LegalPage.tsx` 中的文案给法务/顾问；确认后由开发改文案（或你直接改 `DOCS` 常量后重新部署）。

**完成标准**：三页均无「模板」「示例」字样；运营主体名称与营业执照一致；隐私政策的数据处理描述与实际部署一致（SQLite、DeepSeek BYO Key、备份保留策略）。

**依赖**：无（可与 M07 并行）。**预计**：1–3 天（取决于法务）。

---

### M15 备案号 / 运营主体信息上页面

**操作内容**：在页脚展示备案号与运营主体，链接到工信部备案查询。

**操作方式**：提供备案号给开发，在 `Landing.tsx` 页脚加一行；同时确认隐私政策中的主体信息已更新。

**完成标准**：页脚可见 `京ICP备xxxxxxxx号` 且可点击跳转 `beian.miit.gov.cn`。

**依赖**：M03、M14。**预计**：10 分钟。

---

### M16 内容审核标准确认

**操作内容**：确认《内容规范》的处置流程：谁审、多久响应、如何申诉。

**操作方式**：内部定流程，写入运营手册。机器审核已实现：
`MODERATION_PROVIDER=aliyun|keyword|off`，用户输入与模型输出都会过审，命中只返回分类与文本哈希，
不存原文；导出与页面展示 AI 标识（`docs/compliance.md`）。

**完成标准**：有一份可执行的处置 SOP（含联系人、复核时限、申诉入口）；《内容规范》页面与 SOP 一致；
法务确认 AI 标识文案与生成留痕口径。

**依赖**：代码已完成，剩余法务与运营确认。**预计**：半天。

> 执行细则（负责角色、材料、回退与归档）见 [`launch-runbooks.md`](launch-runbooks.md) §8.5（H4）。

---

## 阶段 5：商业能力（依赖后续开发）

### M17 SMTP 服务申请与通道接入

**操作内容**：申请邮件服务（阿里云邮件推送 / 腾讯云 SES / Resend 等），拿到 SMTP 凭据并注入环境变量。

**操作方式**：服务商控制台完成域名验证（SPF/DKIM/DMARC）→ 创建发信地址 → 获取 SMTP 主机/端口/账号/授权码
→ 在 `.env` 填 `MAIL_TRANSPORT=smtp` 与 `MAIL_*` → 重启 API。

**完成标准**：注册能收到验证邮件、忘记密码能收到重置邮件；任务完成邮件与支付收据可送达；
`/api/health` 显示 `mail: smtp`；连续 20 封测试送达率 ≥ 98%。

**依赖**：代码已完成（SMTP + `mail_outbox` 重试 + 四类模板）。**预计**：1 小时申请 + 域名验证 1–3 天。

> 在此之前，用户可正常注册和创作，只是无法自助找回密码；验证链接只出现在容器日志里（生产不打印正文）。
> 执行细则（负责角色、材料、回退与归档）见 [`launch-runbooks.md`](launch-runbooks.md) §8.3（H2）。

---

### M18 支付商户资质与渠道接入

**操作内容**：申请微信支付商户号（Native 扫码），提交主体资质，配置证书与回调地址。

**操作方式**：商户平台注册 → 提交营业执照与法人信息 → 签约「虚拟服务/软件服务」类目 →
申请 API 证书 → 在 `.env` 填 `WECHAT_*` → 配置公网回调 `WECHAT_NOTIFY_URL=https://域名/api/billing/wechat/notify`。

**完成标准**：真实小额支付一笔，5 秒内 `users.plan` 与到期时间正确、限额立即生效；
重复回调只履约一次；`npm run billing:reconcile` 输出 0 差异；退款流程可走通。

**依赖**：代码已完成（微信 Native 下单 / 回调验签 / 幂等履约 / 对账 / 到期降级，见 `docs/billing.md`）。
**预计**：3–10 个工作日资质 + 0.5 天联调。

> 执行细则（负责角色、材料、回退与归档）见 [`launch-runbooks.md`](launch-runbooks.md) §8.2（H1）、§8.6（H5）、§8.7（H6）。

---

## 阶段 6：验收与观察

### M19 GitHub Actions 结果确认

**操作内容**：打开仓库 Actions 页面，确认最近一次 `main` 的 verify 任务全绿（install → audit → typecheck → test → golden set → build）。

**操作方式**：`https://github.com/<owner>/<repo>/actions`；失败时点开日志，把报错贴回开发。

**完成标准**：最近一次运行全部步骤为绿色；若为红色，已定位到具体步骤并修复。

**依赖**：代码已推送。**预计**：5 分钟。

---

### M20 上线后 7 日观察

**操作内容**：每天花 5 分钟看四项指标，异常时留档。

**操作方式**

```bash
docker compose -f deploy/docker-compose.yml logs --since 24h api | grep -c '"level":"error"'
docker compose -f deploy/docker-compose.yml logs --since 24h api | grep '"status":5' | head
df -h /srv     # 磁盘
docker compose -f deploy/docker-compose.yml ps   # 容器重启次数
```

**完成标准**：7 天内无未处理的 5xx；磁盘使用率 < 70%；备份每日成功；记录一份简短的观察结论（可追加到本文件）。

**依赖**：M07。**预计**：7 天 × 5 分钟。

---

## 附录 A：上线最小路径（只有 1 天时按这个顺序做）

```
M01 → M05 → M04 → M02 → M06 → M07 → M08 → M09 → M10 → M12
（M03 备案、M14 法务、M17 邮件、M18 支付可并行或延后）
```

## 附录 B：常见阻塞速查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 容器启动即退出，日志含 `assertSecureConfig` | `.env` 未配置或仍是默认密钥 | 回到 M05/M06 |
| HTTPS 证书签发失败 | 80/443 不通，或 DNS 未生效 | 查 M02/M04，`docker compose logs caddy` |
| `health` 返回 503 | 数据库文件不可写 / 磁盘满 | 查 `deploy/data` 权限与 `df -h` |
| 用户报「生成失败」 | Key 无效或额度不足 | 让用户重绑 Key；用 `X-Request-Id` 查日志 |
| 忘记密码收不到邮件 | `MAIL_TRANSPORT=console` | 属预期，见 M17 |

## 附录 C：与自动化任务的边界

| 已自动完成（无需你操作） | 仍需你操作 |
| --- | --- |
| `.dockerignore`、compose 收敛 SQLite、日志轮转、`npm ci` | 买服务器、装 Docker、配防火墙（M01/M04） |
| requestId、访问日志、健康检查含 DB 状态 | 配监控拨测与告警接收人（M12） |
| 账号注销、数据导出、邮箱验证/密码重置接口 | 申请 SMTP 并接入通道（M17） |
| 三份合规页面与页脚链接 | 法务定稿、备案号展示（M14/M15） |
| 备份校验脚本、部署手册、README 口径修正 | 配置 cron、做恢复演练（M10/M11） |
| CI 增加依赖审计 | 在 Actions 页面确认结果（M19） |
