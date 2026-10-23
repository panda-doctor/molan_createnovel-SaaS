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
| 事务 | 目前无显式事务 | 版本链写入建议用 `BEGIN/COMMIT`，`DataStore` 需补 `transaction()` |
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
