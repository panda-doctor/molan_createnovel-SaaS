# Postgres 迁移清单（R1）

> 目标：把 `apps/api` 的数据访问从 `node:sqlite` 切到 Postgres 16，且业务代码只改一次（异步化已经在本次完成）。
> 现状：数据访问接口与 SQLite 适配已就绪，`routes/auth.ts` 已迁移作为样板，其余模块仍走 `db.ts` 的同步函数。

> **状态：暂缓（2026-10-23）**
>
> 生产基线已定为单机 SQLite（`deploy/data/novel.db`，卷持久化 + `VACUUM INTO` 备份）。
> 在出现**多实例部署**或**并发写压力**之前不实施本迁移。
> 当前 `DATABASE_URL` 不生效（`config.ts` 只读 `DATABASE_PATH`），compose 已移除 Postgres 服务。
> 恢复迁移时，从「三、执行顺序」开始按顺序推进即可，本文其余设计仍然有效。

## 一、为什么必须先异步化

| 事实 | 影响 |
| --- | --- |
| `node:sqlite` 是同步 API，`pg` 只有异步 API | 不先把调用方改成 `await`，换库时所有 handler 都要重写一遍 |
| Express 4 不捕获 async handler 的 rejected promise | 改成 async 后若漏包 `asyncHandler`，异常会让请求挂起直到超时 |

本次已提供：

- `apps/api/src/data/types.ts` — `DataStore` 接口（`one` / `many` / `exec`，全部返回 Promise）+ `toPostgresPlaceholders()`
- `apps/api/src/data/sqlite.ts` — SQLite 适配，把同步调用包成 Promise
- `apps/api/src/data/index.ts` — 全局 `store` 实例
- `apps/api/src/http.ts` — `asyncHandler`，所有 async 路由必须使用
- `apps/api/src/app.ts` — `createApp()` 与端口监听解耦，集成测试可随机端口起实例

## 二、迁移状态

| 模块 | 文件 | 状态 | 说明 |
| --- | --- | --- | --- |
| 认证与会话 | `routes/auth.ts` | ✅ 已迁移 | 登录/注册/`/me`/通知全部走 `store`；`events` 写入仍用 `logEvent`（见待办） |
| 事件上报 | `db.ts#logEvent` | ⏳ 待迁移 | 目前同步写入，被 6 处调用；建议改为 `store.exec` 并让调用方 await |
| 书籍与卷 | `routes/books.ts` | ⏳ 待迁移 | 9 个端点，SQL 约 20 处 |
| 章节与版本 | `routes/chapters.ts` | ⏳ 待迁移 | 8 个端点，含版本链与回滚 |
| 任务与 SSE | `routes/jobs.ts` | ⏳ 待迁移 | 3 个端点，含长连接 |
| 密钥托管 | `routes/credentials.ts` | ⏳ 待迁移 | 3 个端点 |
| 生成编排 | `generation.ts` | ⏳ 待迁移 | 最大的单文件，含队列、幂等写入、崩溃恢复 |
| 种子数据 | `seed.ts` | ⏳ 待迁移 | 可留在 SQLite，用于本地体验 |

建议顺序：`logEvent` → `books` → `chapters` → `jobs` → `credentials` → `generation` → `seed`。
每迁完一个模块就跑 `npm test` + `node scripts/smoke.mjs`，不要批量迁移后一次性验证。

## 三、方言差异清单（迁移时逐条核对）

| 差异点 | SQLite 现状 | Postgres 写法 |
| --- | --- | --- |
| 参数占位符 | `?` | `$1..$n`，用 `toPostgresPlaceholders()` 统一转换 |
| 自增/主键 | 全部 `TEXT` + 应用层 `randomUUID()` | 保持一致，不用 `SERIAL` |
| 布尔值 | `INTEGER`（0/1） | 建议 `BOOLEAN`；若保留整数需在读写处显式转换 |
| JSON | `TEXT` 存 `JSON.stringify` | 可继续用 `TEXT`，或换 `JSONB` 并按字段查询 |
| 部分唯一索引 | `CREATE UNIQUE INDEX ... WHERE status IN ('queued','running')` | 语法相同，PG 原生支持 |
| 幂等写入 | `ON CONFLICT (book_id, chapter_index) DO NOTHING` | 语法相同 |
| 计数返回类型 | `COUNT(*)` 返回 `number` | `pg` 返回字符串，需 `Number()` 或 `::int` |
| 时间 | 应用层写 `new Date().toISOString()` 到 `TEXT` | 建议改 `TIMESTAMPTZ`，否则字符串比较排序仍有隐患 |
| 事务 | 已提供 `db.ts#transaction()`（`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`） | `DataStore` 需补异步 `transaction()`，Postgres 用 `BEGIN` + 客户端连接 |
| 连接释放 | 单例连接，进程退出即释放 | 必须 `pool.end()`，否则测试与热重载会泄漏连接 |

## 四、实现 Postgres 适配

在 `apps/api/src/data/postgres.ts` 中实现同一份 `DataStore`：

```ts
export function createPostgresStore(pool: Pool): DataStore {
  return {
    dialect: 'postgres',
    async one(sql, ...params) {
      const result = await pool.query(toPostgresPlaceholders(sql), params);
      return result.rows[0] as never;
    },
    async many(sql, ...params) {
      const result = await pool.query(toPostgresPlaceholders(sql), params);
      return result.rows as never;
    },
    async exec(sql, ...params) {
      await pool.query(toPostgresPlaceholders(sql), params);
    },
  };
}
```

`data/index.ts` 按 `DATABASE_URL` 是否存在选择实现，未设置时回退 SQLite（本地开发不变）。

## 五、验证策略

1. **单元层**：`data/sqlite.test.ts` 已覆盖适配器语义；Postgres 实现需另建一套同样的用例（可用 Testcontainers，或 CI 里起 `postgres:16-alpine` 服务）。
2. **接口层**：`app.integration.test.ts` 已覆盖生成幂等 / 版本回滚 / 导出三条链路，切库后同一套用例必须全绿。
3. **双库对跑**：同一批请求分别打 SQLite 与 Postgres 实例，比较响应体（忽略时间戳与 id）。
4. **数据迁移**：写一次性脚本，按 `users → api_keys → books → volumes → chapters → chapter_versions → jobs → notifications → llm_calls → events → feedback` 顺序导入，注意外键顺序。

## 六、验收判据

- [ ] `DataStore` 的两个实现通过同一套用例
- [ ] `npm test`、`npm run smoke` 在 Postgres 实例上全绿
- [ ] 容器重启后数据完整（依赖 `deploy/docker-compose.yml` 的 `./data` 卷与 PG 的 `pgdata` 卷）
- [ ] `DATABASE_URL` 存在时不再打开任何 SQLite 文件

---

## 七、暂缓期的可靠性措施

生产基线是**单机 SQLite + 单写进程**。以下措施把可靠性做到可接受，同时明确不承诺读写分离。

### 7.1 SQLite 参数（`apps/api/src/db.ts`）

| 参数 | 值 | 作用 |
| --- | --- | --- |
| `journal_mode` | `WAL` | 读写不互相阻塞，崩溃后可用 WAL 恢复 |
| `busy_timeout` | `5000` | 等待写锁最多 5 秒，避免瞬时并发直接 `SQLITE_BUSY` |
| `synchronous` | `NORMAL` | WAL 下保证崩溃一致性，显著减少 fsync |
| `wal_autocheckpoint` | `1000` | 每 1000 页自动 checkpoint，防 WAL 膨胀 |
| `PRAGMA optimize` | 启动 + 每日 | 更新查询计划统计，避免索引选择退化 |

### 7.2 单写约束

- 只允许 **1 个 API 实例**；`deploy/docker-compose.yml` 不配置 `replicas`，禁止水平扩容。
- 支付、履约、版本链等资金/一致性写操作通过 `db.ts#transaction()`（`BEGIN IMMEDIATE`）串行化。
- 导出、生成等长任务不在事务内执行，避免长时间持有写锁。

### 7.3 备份与恢复演练

- 每日 `npm run db:backup`（`VACUUM INTO` 在线一致快照），默认保留 14 份，建议异地留存。
- 每月执行一次恢复演练并记录：

```bash
npm run db:backup
npm run db:restore -- .data/backups/novel-<时间戳>.db
# 恢复后重启 API，确认 /api/health 为 ok、随机抽查 3 本书的章节数与导出
```

- 恢复脚本会先把当前库另存为 `.before-restore-<ts>.bak`，误操作可回滚。
- 演练判据：恢复后 `/api/health` 正常、`npm test` 全绿、备份文件与恢复后库的 `PRAGMA integrity_check` 均为 `ok`。

### 7.4 归档与限流

- 12 个月无更新的书可导出归档后删除（先导出 TXT/DOCX，再删库）。
- 生成任务与导出都有并发/字符上限，避免长事务与内存峰值。
- 单用户只保留一个待支付订单，订单 15 分钟自动关闭。

---

## 八、监控与恢复阈值

巡检脚本：

```bash
npm run db:metrics            # 人工查看
npm run db:metrics -- --json  # 接入监控系统
```

输出：库大小、WAL 大小、最新备份年龄、写锁获取 p95、`SQLITE_BUSY` 比例、生成/邮件积压、待支付订单。
超过阈值时脚本以退出码 `1` 结束，可直接接 cron 告警。

默认阈值（可用参数覆盖）：

| 指标 | 阈值 | 参数 |
| --- | --- | --- |
| 单库大小 | > 5 GB | `--max-size-mb` |
| 写锁 p95 | > 50 ms | `--max-write-p95` |
| `SQLITE_BUSY` 比例 | > 0.1% | `--max-busy-ratio` |
| 生成/邮件积压 | > 50 | `--max-backlog` |
| 备份年龄 | > 36 小时 | `--max-backup-age-h` |

### 恢复触发条件（满足任意两条即启动迁移评估）

1. 需要 2 个以上 API 实例，或需要零停机滚动发布。
2. 连续 7 天写 p95 超过 50ms，或 `SQLITE_BUSY` 比例超过 0.1%。
3. 单库超过 5GB，或月增长超过 500MB。
4. 同时运行的生成任务超过 50 个，或磁盘 IO 持续饱和。
5. 合规/高可用要求需要 PITR、托管备份或异地多活。

每季度评审一次：继续暂缓，或进入第九节迁移执行。

---

## 九、恢复迁移的执行概要

1. **代码前置**：完成 `books` / `chapters` / `jobs` / `generation` 的 `DataStore` 异步化（见第二节），补齐 `transaction()`。
2. **适配器**：新增 `data/postgres.ts`，用 `DATABASE_URL` 选择实现；本地默认仍走 SQLite。
3. **迁移脚本**：按外键顺序导入 `users → api_keys → books → volumes → chapters → chapter_versions → jobs → generation_logs → notifications → llm_calls → events → feedback → orders → billing_events → mail_outbox → moderation_logs`。
4. **双写与影子读**：先双写、只读 SQLite；比对 24 小时内的差异（行数与关键字段校验和）。
5. **全量回填与校验**：迁移完成后逐表比对行数与抽样内容，`COUNT(*)` 与金额汇总必须一致。
6. **维护窗口切换**：停写 → 最后一次增量同步 → 切换读路径 → 观察 1 小时 → 保留 SQLite 只读快照 7 天用于回滚。
7. **回滚方案**：切回 SQLite 快照 + 关闭 `DATABASE_URL`；支付订单以 `billing_events` 为准人工核对。

### 不承诺的能力

- SQLite 不支持在线只读副本，**不做读写分离**；扩容以纵向升级与备份恢复为主。
- 暂缓期不引入 OTel/Prometheus 自建栈，指标通过 `db-metrics`、`/api/health` 与 Sentry 覆盖。

---

## 十、月度运维检查清单

- [ ] `npm run db:backup` 成功，备份文件可读且异地留存一份
- [ ] `npm run db:metrics` 无告警，备份年龄 < 36 小时
- [ ] 恢复演练一次（恢复后 `/api/health` 正常、抽查 3 本书可读可导出）
- [ ] `npm run billing:reconcile` 输出 0 差异
- [ ] 确认 API 仍为单实例，无多副本或进程级集群配置
- [ ] 记录数据量、写 p95、`SQLITE_BUSY` 比例，与上月对比
