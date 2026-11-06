# 并发生成卡死事件：原因与修复方案

> **事件日期**：2026-11-06  
> **影响范围**：同一本书同时触发“章节重新生成”和“新章节生成”时，其中一个任务可能永久停在 `running`，前端一直显示加载。  
> **当前状态**：**P0 已修复并验证（2026-11-06）**；P1 运行超时看门狗仍未实现。  
> **严重级别**：P0（用户可见的永久卡死 + 额度被占用）。

---

## 0. 修复摘要（2026-11-06）

已在 `main` 完成 P0 修复：

| 修复 | 位置 | 说明 |
|---|---|---|
| 卷蓝图 single-flight | `apps/api/src/generation.ts` | 同书同卷并发只生成一次 |
| 唯一冲突兜底 | `ensureVolume` / 入队路径 | 撞 `UNIQUE` 时读取已有行/任务，不再抛出 |
| 任务异常收口 | `runJobSafely` | 任何未捕获异常都 `failJob` 并释放额度 |
| 同书任务串行 | `apps/api/src/job-queue.ts` | 同一本书最多一个 running，不同书仍并行 |
| 残留任务清理 | 生产库 `.data/novel.db` | 第 2 章任务标记 `failed`，`reserved` 额度已释放 |
| 回归测试 | `generation-concurrency.integration.test.ts`、`job-queue.test.ts` | 并发卷、异常收口、同书串行 |

验证结果：

- 后端全量 **64 文件 / 478 用例通过**；
- 复现脚本中“重生成 + 新章节”同时入队均进入终态，卷只写入一行；
- 当前这本书已无 `queued` / `running` 任务，刷新页面即可重新生成。

**未完成**：P1 的 30 分钟 `running` 看门狗尚未实现；当前依赖异常收口 + 同书串行防止再次卡死。

---

## 1. 现象

用户在同一本书上同时操作：

- 重新生成一个已有章节；
- 生成一个新章节。

前端开始显示生成中，但其中一个任务一直不结束：

- 页面一直 loading；
- SSE 连接没有终态；
- `jobs.status` 长期为 `running`；
- 该任务的 `generation_logs` 仍为 `reserved`，对应生成额度无法释放。

---

## 2. 复现结果

使用临时 SQLite 库，创建一本没有 `volumes` 行的书和第 1 章，然后同时入队：

```text
第 1 章重新生成（kind = 'regen'）
第 2 章新生成（kind = 'new'）
```

结果：

```text
第 1 章任务：succeeded
第 2 章任务：running        ← 永远不结束
```

后端日志：

```text
job_queue_runner_threw
message: UNIQUE constraint failed: volumes.book_id, volumes.volume_index
```

同时 `volumes` 表中只有一行，说明两个任务在竞争创建同一卷。

---

## 3. 根因链

### 3.1 直接原因：`ensureVolume` 先查后插

位置：`apps/api/src/generation.ts` 的 `ensureVolume`。

流程：

1. 两个任务同时查询 `volumes`，都查不到；
2. 两个任务各自调用模型生成卷蓝图；
3. 两个任务都执行 `INSERT INTO volumes`；
4. 第二个插入撞上：

```sql
UNIQUE (book_id, volume_index)
```

定义位置：`apps/api/src/db.ts` 的 `volumes` 表。

第二个任务抛出唯一约束错误。

### 3.2 为什么没有变成 failed：单章任务没有异常收口

位置：`apps/api/src/generation.ts` 的 `runChapterJob`。

`runChapterJob` 整段没有 `try/catch`，因此：

- `ensureVolume` 抛出的唯一约束错误直接冒泡；
- 任务层没有调用 `failJob`；
- `jobs.status` 不会变成 `failed`；
- `generation_logs` 的 `reserved` 不会释放。

### 3.3 为什么异常被吞掉：队列只记日志

位置：`apps/api/src/job-queue.ts` 的 `dispatch`。

当前逻辑：

```ts
void entry.run().catch((error) => {
  logger.error('job_queue_runner_threw', {
    jobId: entry.jobId,
    message: (error as Error).message.slice(0, 200),
  });
});
```

只记录日志，没有更新任务状态，也没有释放额度。

### 3.4 为什么两个任务能同时跑：只按章节去重

当前唯一索引只限制：

- 同一卷不能有两个 active 的整卷任务；
- 同一章不能有两个 active 的单章任务。

但**没有限制同一本书同时只能跑一个生成任务**，所以：

- 第 1 章 regen；
- 第 2 章 new；

可以同时进入 `running`，共同竞争卷蓝图。

### 3.5 为什么前端一直加载：任务没有终态

前端 `useJobStream` 的设计是：

- SSE 推送任务快照；
- 连接失败后每 3 秒轮询 `GET /jobs/:id`；
- 只有 `succeeded` / `failed` 才停止。

只要后端任务一直是 `running`，前端就会一直等待。  
**前端不是根因，后端任务状态不收敛才是。**

---

## 4. 触发条件

同时满足以下条件时高风险：

1. 同一本书；
2. 至少两个生成任务并发；
3. 目标任务所在卷的 `volumes` 行尚未创建；
4. 两个任务都执行到 `ensureVolume`。

最容易出现的操作组合：

- 新章节生成 + 已有章节重新生成；
- 整卷生成 + 单章重新生成；
- 两个浏览器标签页/两个请求同时触发同一本书的生成。

即使 `volumes` 已存在，同书并发仍可能造成：

- 卷蓝图重复生成（浪费 token）；
- 摘要/人物状态并发更新；
- 章节顺序与记忆窗口不一致。

---

## 5. 修复方案

### P0-1：让 `ensureVolume` 并发安全

文件：`apps/api/src/generation.ts`

实现进程内 single-flight：

```ts
const volumeInflight = new Map<string, Promise<VolumeRow>>();
```

- key 使用 `bookId:volumeIndex`；
- 已存在进行中的 Promise 时直接复用；
- 完成后从 Map 删除；
- 两个任务拿到同一份卷蓝图，只调用一次模型。

同时增加数据库唯一冲突兜底：

```text
INSERT volumes 抛 UNIQUE 约束
  → 重新 SELECT 该卷
  → 返回已存在的行
```

作用：

- 当前单进程下避免重复生成与插入冲突；
- 未来多实例或漏掉 single-flight 时，也不会把任务炸成永久 running。

### P0-2：所有任务统一异常收口

文件：`apps/api/src/generation.ts`

新增 `runJobSafely` 包装器：

```text
try
  await task()
catch error
  如果 job 仍是 queued/running：
    failJob(jobId, message, chapterIndex, errorCode)
  记录结构化日志
```

接入所有入口：

- `enqueueVolume`
- `enqueueChapter`
- `recoverStaleJobs`
- 后台任务重试路径

错误码映射：

| 异常 | error_code |
|---|---|
| LLM 鉴权 | `llm_auth` |
| 限流 | `llm_rate_limit` |
| 超时 | `llm_timeout` |
| 唯一约束/内部错误 | `job_internal` |
| 运行超时看门狗 | `job_timeout` |

注意：

- `failJob` 只对 `queued` / `running` 生效；
- 避免任务已经 `succeeded` 后，因通知/邮件写入失败被反向改成 `failed`；
- `failJob` 已有的 `markJobLogs(id, 'failed')` 会释放额度。

### P0-3：修复入队竞态

文件：`apps/api/src/generation.ts`

`enqueueVolume` / `enqueueChapter` 目前也是“先查 active，再 INSERT”。

并发双击可能撞：

- `idx_jobs_active`
- `idx_jobs_chapter_active`

处理方式：

- 捕获唯一约束；
- 重新查询当前 active job；
- 返回已有 job id；
- 不重复写 `generation_logs` / 不重复占额度。

### P0-4：同一本书任务串行

文件：`apps/api/src/job-queue.ts`

给 `enqueueJob` 增加可选 `bookId`：

```ts
enqueueJob(jobId, priority, run, bookId?)
```

调度器维护：

```ts
const runningBooks = new Set<string>();
```

规则：

- 同一本书同时最多一个 running 任务；
- 其他任务留在 pending，等待该书当前任务结束；
- 不同书仍按全局并发上限并行。

效果：

- “重生成 + 新章节”会顺序执行；
- 避免卷蓝图、摘要、人物状态的同书并发竞争；
- 不牺牲不同用户/不同书之间的并行度。

调用点需要传 `bookId`：

- `enqueueChapter`
- `enqueueVolume`
- 重启恢复
- 后台重试

### P1-1：运行中超时看门狗

文件：`apps/api/src/generation.ts` / `apps/api/src/index.ts`

即使未来再次出现未捕获异常，也不能永久 `running`：

- 每分钟检查；
- `status = 'running'` 且 `updated_at` 超阈值；
- 默认阈值 30 分钟，可通过 `JOB_RUNNING_TIMEOUT_MS` 调整；
- 执行：
  - `failJob(..., 'job_timeout')`
  - 释放 `generation_logs.reserved`
  - 写 `job_watchdog_timeout` 日志

阈值必须大于单章最长可能耗时（LLM 超时 5 分钟 × 重试/重写）。

### P1-2：已有卡死任务的收口

部署修复后：

1. 重启 API，触发 `recoverStaleJobs`；
2. 有 `reserved` 记录的 running 任务重新入队；
3. 修复后的 `ensureVolume` 不再撞唯一约束；
4. 无 `reserved` 的 running 任务标记为 `interrupted`；
5. 后台“生成日志”页面可查看失败原因并重试。

---

## 6. 测试计划

新增 `apps/api/src/generation-concurrency.integration.test.ts`。

### 6.1 并发复现回归

- 临时库；
- 创建书和第 1 章；
- 不创建 `volumes`；
- 同时入队第 1 章 regen、第 2 章 new；
- 等待终态。

断言：

- 两个任务都不是 `running`；
- 至少一个成功；
- `volumes` 只有一行；
- 无 `UNIQUE constraint` 导致的任务永久 running；
- `generation_logs` 无残留 `reserved`。

### 6.2 同书串行

- 同一本书入队两个任务；
- 第二个在第一个结束前不得进入 `running`；
- 不同书仍可并行。

### 6.3 异常收口

- 模拟 `ensureVolume` 或生成过程抛错；
- 断言：
  - 任务变 `failed`；
  - `error_code` 有值；
  - `generation_logs` 无 `reserved`。

### 6.4 重复入队

- 同一章并发两次 `enqueueChapter`；
- 只产生一个 job；
- 不返回 500。

### 6.5 全量回归

```powershell
cd D:\Project\n8n_novel\novel-saas

node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json --noEmit
node node_modules/vitest/vitest.mjs run --reporter=dot

cd ..\novel-regulation
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
npm run build
```

---

## 7. 观测与验收

### 新增日志字段

- `job_id`
- `book_id`
- `chapter_index`
- `error_code`
- `duration_ms`

### 验收标准

- [ ] 不再出现任务 `running` 但无 SSE 终态；
- [ ] 所有异常都能落到 `failed`，额度释放；
- [ ] 同一本书并发任务串行执行；
- [ ] 卷蓝图只生成一次；
- [ ] 前端不再永久加载，失败时显示可重试错误；
- [ ] 全量测试与类型检查通过。

---

## 8. 实施顺序

1. `ensureVolume` single-flight + 唯一冲突兜底；
2. `runJobSafely` 异常收口；
3. `enqueueChapter` / `enqueueVolume` 唯一冲突处理；
4. 同书任务串行；
5. 看门狗；
6. 并发回归测试；
7. 文档与部署说明。

## 9. 明确不做

- 不引入 Redis / 外置队列；
- 不修改数据库表结构（本轮无需迁移）；
- 不做多实例分布式锁；
- 不把前端 loading 作为根因修复；前端只做最终显示。

多实例场景下，single-flight 失效，但数据库唯一冲突兜底仍应保证任务不会永久 `running`；真正的多实例并发锁留到外置队列阶段。

---

## 10. 相关代码位置

| 文件 | 作用 |
|---|---|
| `apps/api/src/generation.ts` | `ensureVolume`、`enqueueChapter`、`runChapterJob`、`runVolumeJob` |
| `apps/api/src/job-queue.ts` | 任务调度、未捕获异常处理 |
| `apps/api/src/db.ts` | `volumes` 表唯一约束、`jobs` active 索引 |
| `apps/api/src/quotas.ts` | `generation_logs` 占额/释放 |
| `apps/api/src/routes/chapters.ts` | 章节重新生成入口 |
| `apps/api/src/routes/books.ts` | 新章节/整卷生成入口 |
| `apps/web/src/hooks/useJobStream.ts` | SSE/轮询等待逻辑 |
| `apps/web/src/pages/BookDetailPage.tsx` | 新章节与重生成任务状态 |
| `apps/web/src/pages/Workbench.tsx` | 工作台重生成状态 |