# 后端接口与数据/记忆存储评估

> 进度更新：2026-10-28（第二十一轮）。**管理后台**立项并完成阶段 1 后端：管理员独立账号体系、会话 scope 隔离 + epoch 吊销、RBAC 权限目录与动态菜单、写操作审计、登录限流与审计；前端脚手架（`novel-regulation`）在阶段 1 内并行交付。测试 415 例 / 54 文件全绿。

### 0.17 管理后台（阶段 1）

**为什么新建而不是复用用户体系**：运营/客服不是付费用户。混进 `users` 会污染留存、额度与账单统计；且管理端的会话一旦与用户会话同源，一个被盗的用户 cookie 就可能变成后台入口。

**后端结构**（`apps/api/src/admin/` + `routes/admin/`）：

| 文件 | 职责 | 关键决策 |
|---|---|---|
| `permissions.ts` | 权限目录 + 角色映射 | **写在代码里**。能配权限的后台必须先解决"谁配谁"，否则是自提权的洞。未知角色返回空权限（默认拒绝） |
| `menu.ts` | 菜单目录 → 按权限裁剪 | 菜单由后端下发，前端不维护菜单表，避免"隐藏了菜单但接口还开着" |
| `session.ts` | 管理员会话 | 独立 Cookie `molan_admin_sid`、8 小时、签名带 `scope='admin'`；每请求查库，禁用/改角色立即生效 |
| `audit.ts` | 审计 | 资金与权限类操作与业务写入**同事务**，`recordAudit` 失败即抛出 |
| `seed.ts` | 首个管理员 | 幂等；已存在时**不重置密码**（要重置须 `--force`） |

**安全设计（含一次自查纠正）**：
- `crypto.ts` 的会话签名新增 `scope` 与 `epoch`，**向后兼容**（老 token 无 scope 视为 user）。
- 双向隔离：用户 token 当管理员用 → 401；管理员 token 当用户用 → 401（有测试）。
- **无状态会话无法吊销**——最初版本登出只清 Cookie，重放旧 token 仍然有效。改为 `session_epoch`：登出与改密码都自增，已签发 token 立即作废。这是本轮自查发现的真问题，不是测试挑刺。
- 登录失败与不存在的邮箱返回完全相同文案，不泄露账号是否存在；失败与成功都写审计。

**验证**：tsc 0 错误；后台 21 例（权限矩阵 12 + 集成 9）通过；全量 415 例通过；`seed:admin` 实跑两次确认幂等。

**下一步（阶段 2）**：用户管理 CRUD（改方案/补额度/禁用）+ 审计可见。注意约束：方案限额只能改 `users.plan`，不得写自定义配额数字，否则与 `PLAN_LIMITS` 脱节。

### 0.16 本轮变更（2026-10-28，保留期与备份加密）

**#10 日志与事件保留期**（`apps/api/src/retention.ts`）——修掉"四张表无限增长"：

| 表 | 默认保留 | 说明 |
|---|---|---|
| `llm_calls` | 30 天 | 调用遥测 |
| `events` | 90 天 | 行为事件 |
| `notifications` | 30 天 | **只删已读**——未读是用户还没看到的信息 |
| `generation_logs` | 90 天 | 额度账本，留久一点 |

- 默认**真删**（保留期不生效比删多了更危险），`RETENTION_DRY_RUN=1` 只统计；保留期可用 `RETENTION_*` 环境变量覆盖。
- 单表单次最多删 `RETENTION_BATCH_LIMIT` 行（默认 5 万），避免长事务卡写锁；挂在既有每日维护 tick 上，与 `PRAGMA optimize` 各自 try。

**#11 备份加密**（`scripts/db-backup.ts`，由 `.mjs` 改为 tsx）——修掉"备份明文且同盘"：
- 复用 `crypto.ts` 的信封加密（与用户 API Key 同格式）。**改 tsx 的原因**是不想在脚本里重写一份加密逻辑。
- 流程：`VACUUM INTO` → **先 `integrity_check`** → 加密为 `.db.enc` → 删临时明文。校验必须在加密之前——加密后出问题就查不出来了。
- 恢复：解密到临时文件 → 校验完整性 → 通过后才另存 `.bak` 并覆盖；**MASTER_KEY 不匹配时直接退出，现有库不动**。
- 兼容旧明文 `.db`；`db-verify.mjs` 遇到 `.enc` 给出可执行替代命令。
- ⚠️ **MASTER_KEY 丢失 = 备份不可恢复**（AES-GCM 认证失败），须与备份分开保管；未设置 `MASTER_KEY` 时脚本会警告"内置默认密钥强度有限"。

**验收（7 个场景）**：只产出 `.enc`（明文残留 0）／`--verify` 通过／`--list` 标注 `[加密]`／**错误密钥恢复 exit 1 且库未被改动**／正确密钥恢复成功／旧明文恢复成功／`db:verify` 对 `.enc` 给替代命令。

**两次踩坑记录**：① 用 PowerShell 内联 `node -e` 传含引号的 SQL，多层转义把语句弄坏，导致库没建成、后续断言全错位——改用单个 Node 脚本 + `spawnSync` 参数数组后一次通过；② 一次误把测试库指向真实库，在 `.data/backups` 生成了 3 份测试备份，已删除并确认原有备份未被触碰。

### 0.15 本轮变更（2026-10-27，仓库卫生与镜像瘦身）

**清理（无代码影响）**：

| 项 | 判定 | 处置 |
|---|---|---|
| `packages/contracts` | 空壳：`src/` 空目录、git 未跟踪（git 不跟踪空目录）、**全仓零引用** | 删除 |
| `shots/` | 本机产物：10 个文件 2.5 MB、git 未跟踪、已在 `.gitignore` 与 `.dockerignore`、`shots.mjs` 会自动重建 | 删除 |
| `packages/engine/evals/fixtures` | **保留**：5 个文件被 git 跟踪，被 `run-eval.ts` 读取，CI 每次推送都在跑（`ci.yml:41-42`） | 不动 |
| 39 个测试文件 | **保留**：CI 在用；实测 `apps/web/dist` 里含 `describe(`/`expect(` 的文件数 = 0（不进前端产物） | 不动 |

**镜像瘦身**——关键约束：`apps/api` 的 `start` 是 `tsx src/index.ts`，且 `@novel/engine` 的入口是 `./src/index.ts`（TS 源码），所以**运行时镜像必须保留 tsx**，不能简单 `--omit=dev`。

1. `tsx` 从根 `devDependencies` 移到 `@novel/api` 的 `dependencies`（语义修正：start 脚本本来就用它）；刷新 `package-lock.json`。
2. `deploy/Dockerfile` 在 web 构建后加 `RUN npm prune --omit=dev`。
3. `.dockerignore` 增 `**/*.test.ts`、`**/*.test.tsx`、`**/evals`。

**已验证（本机）**：
- 干净副本 `npm ci` **exit 0**（216 个包，tsx 就位）——证明锁文件改动对 CI 安全。
- 模拟 `npm ci → build → prune` 后，用 ESM 探针确认 `@novel/engine`、`express`、`config.ts`、`export/zip.ts` 都能被 tsx 加载；`vitest/typescript/playwright/concurrently` 已被剪掉。
- 全量 379 例、typecheck 0。

**未验证（本机没有 docker 命令）**：镜像实际体积、容器能否启动、`/api/health`、镜像内是否还有测试文件。部署机验证命令：
```bash
docker build -f deploy/Dockerfile -t molan:after . && docker image ls molan
docker run --rm molan:after sh -lc "find /app -name '*.test.ts' -not -path '*/node_modules/*' | head"
docker run --rm -p 8787:8787 molan:after     # /api/health 应 200
```
**在部署机验证通过前不要发版。**

**一次失误记录**：我直接在用户正在运行的 dev 服务器上跑 `npm ci`，Windows 的文件锁导致它失败，并把 `node_modules` 删成半残（typecheck 立刻报 tsc 找不到）。已用 `npm install` 修复，并改为**在临时干净副本里**做安装验证。教训：验证安装类操作不要碰正在运行的工作树。

### 0.14 本轮变更（2026-10-27，优先队列与批量导出）

**优先队列**（`apps/api/src/job-queue.ts`）——修掉改造前的三个真实问题：

| 改造前 | 现在 |
|---|---|
| 入队即 `setImmediate` 执行，**无全局并发上限** | 同时运行数 ≤ `MAX_CONCURRENT_JOBS`（默认 2，1-8 可配）。工作室档 6 本书不再同时跑 6 个卷任务去撞自己的 DeepSeek 限流 |
| 所有用户一视同仁，工作室档承诺的「优先队列」无承载 | 按方案优先级派发：工作室 > 创作者 > 试用；同优先级 FIFO（不饿死先来的）。**不抢占**正在执行的任务 |
| 重启后 `recoverStaleJobs` 把 queued/running **一律判失败** | 从 `generation_logs` 的 `reserved` 记录**重建剩余章节并续跑**（已完成章节是 done，天然跳过）；没有剩余工作的才判失败并释放额度 |

任务抛错也必定释放槽位（`finally` 里派发下一个），不会因为一个坏任务把队列永久卡死——有测试专门覆盖。

**批量导出**（`POST /books/export-batch`，工作室档）：
- `apps/api/src/export/zip.ts`：**自写最小 ZIP 写入器**（store 方式 + CRC32 + UTF-8 文件名标志位），零新依赖——引入 zip 库会新增供应链，而本项目的依赖审计要求 0 漏洞。
- 验证方式不靠"结构看起来对"：**用 Windows 自带 Expand-Archive 实测解压**，确认中文文件名与内容都正确。
- 边界：一次最多 10 本、本批正文合计 ≤300 万字；逐本串行渲染（DOCX 是 CPU 密集的，并行会同时占多份内存）；文件名净化防止标题里的 `/` 或 `..` 逃出目录；非工作室档返回 403 并说明原因。
- 售卖文案同步改为陈述能力（`billing/plans.ts`），计费测试的约束从"必须标排期"改为"不得出现『排期中』"。

**前端入口**（书架页）：工作室档显示「批量导出」按钮 + TXT/DOCX 选择，打包中禁用按钮；草稿（planning）不参与导出（没有正文）；失败时用页面既有错误条展示服务端消息（如 413 超体积）。非工作室档不显示入口，服务端仍以 403 兜底。
**验收**：浏览器实测——按钮可见 → 点击真的下载到 `墨阑-批量导出.zip`（134 KB 真实正文）、zip 魔数正确、包内含书名与 `.txt` 条目、忙碌态复原。

### 0.13 本轮变更（2026-10-27，提示词资产化 P3b/c：可回放评测）

**为什么需要**：P0～P3a 改的都是提示词，而"改好了没有"此前只能靠主观感觉。评测是让后续每次调整可验证、可归因的前提。

**四条反自欺护栏**（这是本轮真正的交付物，而不是"跑通一个脚本"）：

| 护栏 | 做法 | 不这样做会怎样 |
|---|---|---|
| **默认 dry-run** | 不加 `--confirm-cost` 只打印成本预估与两侧差异 | 一次误操作就是 2N 次模型调用 |
| **样本数不足就明说** | `N < 3` 时打印"只能判断是否崩，不能作为结论" | 单次采样的噪声大于信号，等于自欺 |
| **变量可比性硬断言** | 用各自真实段文本构建完整提示词，把该段替换成同一标记后比对全文；不等即**拒绝运行** | 差异归因不到提示词上，结论无意义 |
| **默认不留正文** | 只存指标与哈希；`--keep-samples` 才写样本 | 与 P0"`llm_calls` 不存正文"的隐私决定冲突 |

**评测指标是客观可算的，不需要 LLM 当裁判**（避免"用模型评模型"的循环）：结构合规率、主角团平均人数、人物字段完整率、角色词表合规率、**跨样本姓名重复率**（"多本书内容重复"的直接度量）、平均字符数、耗时。
演示模式下生成是 topic 确定性的，两侧指标必然相同——脚本会明确提示"此时评测只验证流水线，不反映真实模型差异"。

**可比变量**随结果存档：模型名、温度、maxTokens、取向（两侧固定同一个）、输入哈希、两侧段 sha256、样本数——事后能核对结论是在什么条件下得出的。

**评测范围**：当前只支持 `canon.skeleton` / `canon.requirements`（人物同质化的源头就在 canon 提示词）。针对章节提示词的评测（style/platform 等）需要先生成章节，成本与设计都不同，列为后续。

**本轮修掉的两处自身缺陷**（都值得记录）：
1. `assertPromptEquivalence` 初版写成**同义反复**——两侧传同一个占位符必然相等，什么都证明不了。改为"用各自真实段文本构建 → 替换成同一标记 → 比对全文"，并补了**负例测试**证明它真的会拒绝。
2. 测试里负例两侧给的是同一段正文，导致本该抛错却没抛——负例必须让"被评测段确实不同"。

### 0.12 本轮变更（2026-10-27，提示词资产化 P3a：审稿尺度）

**为什么**：原先只有一套写死的审稿口径。悬疑/推理需要更严的信息链审查，而日常向作品按悬疑口径审会被大量误判为 P0（触发无谓重写、烧掉模型预算）。不同类型应当能用不同尺度。

| 尺度 | 定位 | 判定口径差异 |
|---|---|---|
| `standard`（默认） | 签约编辑口径，只看硬伤 | **逐字引用既有常量**，不选尺度的书零行为变化 |
| `strict` | 悬疑/推理向 | 信息链断裂、伏笔提前消费、因果链缺环、动机未交待也判 P0（"宁可多改一轮"） |
| `lenient` | 日常/轻松向 | 只有"设定被明确违反 / 前章事件被原样重演 / 本章任务完全没推进"才判 P0；其余记 P2 不阻断 |

**安全边界**：
- **书级只能选预设，不能写自由文本**（zod `z.enum(reviewToneIds())`）：让用户自由撰写审稿提示词等于给了他绕开质量引导层的机会。全局仍可通过段覆盖机制微调某个尺度（`review.role.strict` 等）。
- **QC 硬门不随尺度变化**：AI 套话 / 禁意象 / 引号外我 / 字数永远由 `qc.ts` 精确扫描——尺度只影响 LLM 审稿对**叙事问题**的判断。
- **产品底线不因宽松而消失**：`lenient` 仍把"虚构能力结算"与"系统泄露给他人"保留为 P0（有测试断言）。
- 每套尺度都必须自带完整输出结构（含 `verdict`），否则审稿结果解析不了 → `decide()` 会保守判重写（有测试断言）。
- `standard` 沿用历史段 key（`review.role` / `review.struct`），不重命名，避免无谓改动。

**未做**：P3b/c 可回放评测与反自欺护栏（`prompt_eval_runs`、`scripts/prompt-eval.ts`）。

### 0.11 本轮变更（2026-10-27，提示词资产化 P2b：人物状态时间线）

**设计要点（与"再建一套记忆"的原方案的区别）**：

| 决策 | 理由 |
|---|---|
| 状态表是**卷概要的结构化副产物**，同一次模型调用产出 | 单独再调一次模型 = 同一事实两个来源（迟早漂移）+ 翻倍成本 |
| 逐卷一行（**时间线**），不是"当前状态一行" | 可追溯人物弧线，能对照 canon 里静态的 `growth_arc` 检查是否偏离 |
| **只注入差异**：与上一卷相同的字段不再注入，整条无变化则不注入 | `canonSlim` 已占 570+ 字符，再重复一遍人物档案会挤掉细纲与红线的注意力 |
| 同时注入**审稿**提示词，并写明判据 | canon 硬门的"信息链断裂"此前是抽象要求；有了"人物此刻已知什么"，它才可判定 |
| 只列**实际发生变化**的人物 | 避免把静态设定重复抄进每一卷 |

**可靠性**：
- 结构化解析失败**降级**为"把原文当散文概要"（= P2a 行为），人物状态是增强项，不该拖垮卷概要。
- 概要与人状态在**同一事务**落库：要么都成功，要么都不写（避免只剩半条记忆）。
- 注入有上限（`MAX_CHARACTER_STATE_CHARS = 800`），字段级差异计算 + 总字数截断。
- 两处新段在缺失时**不留痕**（golden 基线与新增断言双重验证：无状态记录时正文与审稿提示词均逐字不变）。

**未做**：P3a 审稿尺度（strict/standard/lenient）、P3b/c 可回放评测与反自欺护栏。

### 0.10 本轮变更（2026-10-27，记忆注入痕迹 + P2a 端到端验收）

**补的缺口**：P2a 只做了单元测试（`compressVolume` 与注入两侧），"整卷任务触发压缩 → 后续章节真的注入"这条链路没有验证。原先我打算"读提示词原文来断言"——那个思路是错的：读原文既脆又难维护。

**做法**：新增 `chapters.memory_json`，记录本章实际注入的记忆：

```json
{ "volumeSummaries": 1, "recentChapters": 3,
  "chars": { "canon": 571, "cast": 392, "previous": 600, "volumeSummaries": 42, "outline": 200, "redline": 120 } }
```

它不是调试钩子，而是两件正经用途：① 作者能看到"这章参考了什么"；② 提示词 A/B 评测需要的**可比变量**（确认两侧记忆条件一致）。且**不含正文**，没有隐私面。

**端到端验收（演示模式，零 token）**：写入前 5 章 + 卷概要 → 触发第 6 章生成 → 断言 `memory_json`：
- 有卷概要 → `volumeSummaries: 1`、`recentChapters: 3`、`chars.volumeSummaries > 20` ✓
- 没有卷概要 → `volumeSummaries: 0`（存量书行为不变）✓
- 把 `policies.memory.recentChapters` 改成 1 → 真实生成路径只注入 1 章 ✓（顺带证明了 P1 的策略接线在端到端链路上生效，此前只有单元测试）

### 0.9 本轮变更（2026-10-27，提示词资产化 P2a：卷级长程记忆）

**解决的缺口**（此前文档自认的 P2 债务）：记忆窗口固定「最近 3 章」，第 50 章生成时第 20 章发生过什么完全不进提示词；卷蓝图的防重演要求是"同一事件在**卷内**只出现一次"，**跨卷重演没有任何机制保障**；审稿的"重演前章"判据也只覆盖本卷。

**做法**：
1. 一卷全部章节写完后（`runVolumeJob` 收尾），把该卷各章摘要交给**一次**模型调用压缩成 200-300 字概要，写 `volume_summaries`（`UNIQUE(book_id, volume_index)`，同一卷只压缩一次）。
2. 章节生成时注入【已完成卷的概要（更早的剧情，禁止与之矛盾或重演）】。
3. 演示模式有确定性 `mockVolumeSummary`，无 Key 也能跑通全链路。

**可靠性与安全约定**：
- **无概要时输出逐字不变**：该段为空串时被 `.filter(Boolean)` 去掉，连空行都不留（`prompts.snapshot.test.ts` 的 golden 基线直接证明了这一点）。
- **双重上限**：注入只带最近 5 卷（`MAX_VOLUME_SUMMARIES`）且总字数 ≤2000（`MAX_VOLUME_SUMMARY_CHARS`）——20 卷的书不会把提示词撑爆、不会挤掉细纲与红线的注意力。
- **失败不阻断**：压缩失败只告警 + 记 `volume_summary_failed` 事件，本卷任务照常成功；空输出不写半成品（宁可没有卷概要与不要往记忆里塞空记录）。
- **不重复花钱**：已有概要的卷直接返回，不重复调用模型。

**未做**：P2b 角色状态表（从卷概要提炼主角团"当前状态"并注入）；P3 A/B 对比与 `review.tone`。

### 0.8 本轮变更（2026-10-27，提示词资产化 P1：书级策略）

结论先行：**核心创作闭环、边界能力、记忆一致性与商业化闭环均已补齐（55 个端点）**。长程记忆（卷级概要 + 人物状态时间线）已于 2026-10-27 补齐；后端剩余缺口只剩**队列与限流外置**（多实例部署前提）；用户端剩余 3 项产品决策见第九章。支付已接入微信 Native，未配置商户参数时仍可后台改 `users.plan` 手动开通。

### 0.8 本轮变更（2026-10-27，提示词资产化 P1：书级策略）

**解决的两个真实限制**（原先都写死在代码里）：

| 限制 | 改造前 | 现在 |
|---|---|---|
| 每章只注入 2 人 + 每 3 章换 1 名反派（`engine/cast.ts`） | 写群像的书永远只能每章出现 2-3 个人 | `policies.cast`：`always`(1-6) / `rotate`(0-4) / `rotateVillainEvery`(0-20，0 = 从不注入反派) |
| 近 3 章摘要写死（`generation.ts` 的 `LIMIT 3`） | 长书想省 token 或拉长记忆窗口都改不了 | `policies.memory.recentChapters`(0-10，0 = 不注入) |

**安全/可靠性约定**：
- **默认值等于改造前行为**：不配置策略的书输出逐字不变（`DEFAULT_BOOK_POLICIES` = `{recentChapters:3}` + `{always:2, rotate:1, rotateVillainEvery:3}`）。
- **所有数值双向夹紧**：脏数据回落默认值并夹到合法区间——配比或窗口失控会直接烧模型预算。
- **API 用 `strict()` 拒绝未知字段**：拼错字段名却静默不生效，比直接报错更难排查；越界数值返回 400 而非静默夹紧。
- **策略不计入 `settingsKeys`**：只影响后续章节，设定卡生成后仍可调整（与 `stylePreset` 同理），建书字段仍返回 409 `canon_locked`。
- `LIMIT 0` 在 SQLite 里表示"不限制"，所以 0 必须**显式跳过查询**——这类语义陷阱直接写在代码注释里。

**交付**：`engine/cast.ts`（策略 + 夹紧）、`apps/api/src/book-policies.ts`、`books.policies_json` 列、`routes/books.ts`（zod + 存取 + 详情返回完整策略）、生成路径接线（`castFor` 与摘要窗口）。

**未做**：策略的前端表单（当前通过 API 设置；`GET /books/:id` 已返回完整策略）、`review.tone` 审稿尺度（需先定义多套审稿口径，留到 P3 与 A/B 一起做）。

### 0.7 本轮变更（2026-10-26，提示词资产化 P0）

**为什么做**：实测提示词里固定文本占比为 —— 设定卡 **92.7%**（2006/2164 字符）、卷蓝图 **65.1%**、单章正文 **21.0%**。人物跨书趋同的源头正是那张 92.7% 固定的设定卡提示词（JSON 骨架即诱导，模型低温照抄）；而改一次措辞要改代码 + 重新部署，且**无法回答"这章是用哪版提示词生成的"**（`llm_calls` 只存元数据）。本轮把提示词从"代码常量"变成"可版本化的资产"。

**八条安全不变量**（本轮的验收标准）：

| 编号 | 不变量 | 落实方式 |
|---|---|---|
| S1 | 零覆盖 ⇒ 与改造前**逐字一致** | `prompts.snapshot.test.ts` 用 golden 文件钉住 7 条提示词（含无取向/无 cast 的分支） |
| S2 | 有覆盖但读不出 ⇒ **抛错并告警，绝不静默回落** | `PromptSegmentError`：解密失败或哈希不一致即失败，任务记 `prompt_segment_invalid` |
| S3 | **质量口径不可覆盖** | 白名单只含 14 个"文本取向"段；`qc.*` 与 `decide()` 判定只存在于代码 |
| S4 | 覆盖文本入库前必须过审 | CLI 写库前调 `assertContentAllowed(scene='prompt_override')` |
| S5 | 覆盖文本**加密存储** + **不新增 HTTP 管理端点** | 复用 `crypto.ts` 的 AES-256-GCM 信封加密；全部操作走 CLI |
| S6 | 段表**只追加不修改**，回滚 = 切 `is_active` | 部分唯一索引 `WHERE is_active = 1` + 单事务切换 |
| S7 | 生成时落 `prompt_hash` + `prompt_versions_json` | `chapters` 两列，由 `segmentSnapshot()` 在生成前取快照 |
| S8 | 覆盖系统不可用不影响既有生成路径 | 无覆盖时解析器返回代码默认值，与原路径同一分支 |

**交付内容**：

| 文件 | 作用 |
|---|---|
| `packages/engine/src/segments.ts` | 4 个可覆盖段的默认文本 + **占位符机制**（`{{totalVolumes}}` / `{{characterRoles}}`，未知占位符直接抛错）+ `validateSegmentText` |
| `packages/engine/src/prompts.ts` | 四个构建器新增可选 `overrides`；`canon.skeleton` / `canon.requirements` / `blueprint.requirements` / `summary.spec` 可被替换 |
| `packages/engine/src/fixtures/prompt-golden/*.txt` | 7 份逐字基线（失败时报出首个差异位置与上下文） |
| `apps/api/src/prompt-store.ts` | 解析链（覆盖 → 代码默认）、60s 缓存、白名单、加密写入、回滚、校验、快照 |
| `apps/api/src/db.ts` | `prompt_segments` 表 + 激活唯一索引 + `chapters` 两列追溯 |
| `scripts/prompt.ts`（`npm run prompt`） | `keys / list / show / diff / set / rollback / verify`，默认 dry-run，`--apply` 才写 |

**与方案的三处偏差（都是为了安全/可靠）**：
1. `chapter.directives` **未做成可覆盖**——正文提示词固定部分仅 21% 且以质量与格式指令为主，改动收益低于风险；需要时再开。
2. `llm_calls.prompt_hash` **未写**——需要把哈希穿透 `callLlm` 的 8 个调用点，收益低于侵入成本；追溯落在章节这一durable 载体上已经够用。
3. CLI 用 **`.ts` + tsx** 而非 `.mjs`——需要复用信封加密与占位符校验；在脚本里重写一份加密逻辑属于安全债。

**未做（后续阶段）**：P1 书级策略（`policies_json`：记忆窗口、群像配比、审稿尺度 + 书级"只能选预设"覆盖）；P2a 卷级摘要（长程记忆，跨卷防重演）；P2b 角色状态表；P3 A/B 对比脚本。

### 0.6 本轮变更（2026-10-26，降低跨书同质化 + 文风预设）

| 项 | 内容 |
|---|---|
| A 演示模式人物变体 | 新增 `apps/api/src/mock-cast.ts`：按 topic 确定性抽一组人物（名字与性格/说话方式/动机/外貌/成长弧线各 6 组池），`applyCast` 把语料里写死的「陈默/温柚/周启明/钱四海」**单遍**替换。**同时修掉一个真实 bug**：演示正文原先拿不到 canon，作者改了人名后生成的章节仍写「陈默」；现在人名从这本书的 canon 派生（`castFromCanon`，主角按 role 优先），正文与摘要都跟着变 |
| B 人物具体性 | `buildCanonPrompt` 硬性要求新增第 7 条：性格须含可观察的行为习惯或自相矛盾之处、外貌须与身份处境绑定（换个角色不成立）、说话方式须给出可辨认的口头禅/句长/称呼习惯。**刻意不用禁词表**——模型换个近义词照样套路，正面要求具体性才有效 |
| C 文风预设 | 新增 `packages/engine/src/style.ts`：4 个预设（沉稳白描＝原 `DEFAULT_STYLE_BLOCK` **逐字相同** / 高张力爽文 / 细腻情感 / 轻快日常），每个都必须写明 AI 词与引号外我红线（测试强制，否则只会白跑重写）。`ChapterPromptInput.styleBlock` 与 `platformBlock` 同范式；新增 `books.style_preset` 列 + zod 校验（非法 id 返回 400 而非静默回落）+ 详情返回；新建页可选、详情页展示。**硬质量门不受影响**：AI 词/禁意象/引号外我/字数由 `qc.ts#runQc` 独立扫描生成结果。`stylePreset` 不计入 `settingsKeys`，设定卡生成后仍可改（只影响后续章节） |
| D 人设取向 | 新增 `packages/engine/src/orientation.ts`（12 条可执行取向）+ `randomOrientation()`；`buildCanonPrompt` 增参 `orientation` 并注入【本次人设取向】段；两条生成路径（异步任务与 `?sync=1`）各随机抽一条并写入 `canon.orientation`；`CanonPreview` 展示 chip，便于解释不同书的人设为何不同，也便于日后按取向重生成 |

> 提示词类改动（B/D）的回归边界：`packages/engine/evals/run-eval.ts` 跑的是 QC 分析器与夹具，**与提示词文本无关**，只能证明没误伤 QC 常量；真实效果需绑定国内厂商 API Key 生成 1–2 本后人工抽检（属人工步骤）。

### 0.5 本轮变更（2026-10-26，新建页与设定卡人物编辑）

| 项 | 内容 |
|---|---|
| 题材下拉 | 新增 `apps/web/src/lib/genres.ts`（14 个主流题材 + 一句话取向提示）；新建页题材字段改 `<select>`，不在预设里的存量值与自定义值插到选项最前，并保留「自定义…」文本兜底；服务端仍只校验 1–24 字符，不改变 `books.genre` 的存储形态 |
| 人物可编辑 | 新增共享组件 `CastEditor`（姓名/定位/性格/说话方式/深层动机/标志性外貌/成长弧线，支持增删与上移下移；少于 2 人时禁用删除）；接入新建页预览步骤与详情页设定卡弹窗；补齐前端 `CanonCharacter.growth_arc` 类型 |
| 定位词表 | 「定位」由文本输入改为固定四项下拉：**主角 / 配角 / 反派 / 路人**（`CHARACTER_ROLES`）。存量旧写法（女主、重要同伴等）经 `roleOptions()` 作为「当前值」插到最前并保持选中，**不清空、不做迁移**；新增人物默认「配角」。服务端 `role` 仍是自由字符串，不加枚举校验 |
| 注入顺序按定位排序 | `castFor` 注入每章前先排序：**主角 → 配角 → 反派 → 路人**（`packages/engine/src/cast.ts` 的 `orderCast`/`pickCast`）。此前固定取前 2 位，作者若把路人/反派排在前面就会占掉「每章必注入」的席位。同一定位内保持作者顺序（稳定排序），历史写法（女主/重要同伴）与配角同级；**只改注入顺序，不改写 canon 里存的数据** |
| 人工补齐（salvage） | 新增 `books.canon_draft_json`：异步任务与 `?sync=1` 两条生成路径在校验失败时保留模型半成品；`GET /books/:id` 新增 `canonDraft`（仅设定卡未建立时返回）；失败卡片新增「手动补齐人物」，补齐后走 `PATCH /books/:id/canon` **一并完成 planning→ready 与卷结构写入**（该端点此前只写 `canon_json`，补齐成功会卡在 planning） |
| 校验口径统一 | `PATCH /books/:id/canon` 改为复用 `canon.ts#validateCanon`，422 文案由笼统的「需要世界观/主线/…」改为列出**具体**缺项，与生成路径同口径 |
| 提示词加固 | `buildCanonPrompt`：硬性要求新增「protagonist_team 至少 2 人且各字段不得留空」，JSON 骨架的主角团示例由 1 个改为 **2 个**（模型照抄单元素数组正是「主角团至少 2 人」失败的根因）；第二个示例的 role 用「配角」，并在硬性要求里限定 role 只能取四项词表之一，避免模型继续产出「女主/重要同伴」这类会在下拉里退化成兜底项的写法 |

### 0.4 本轮变更（2026-10-25，档位口径收口）

| 项 | 内容 |
|---|---|
| 限额调整 | 创作者：3 本 / 每本每天 **4** 章 / 每卷 **18** 章；工作室：**6** 本 / 每本每天 **6** 章 / 每卷 30 章（原 99 本 / 不限）。试用档不变 |
| 单一事实源 | 售卖权益文案改为由 `plans.ts#PLAN_LIMITS` **派生**（`billing/plans.ts` 的 `quotaFeatures()`），不再手写数字；新增契约测试断言弹窗文案与限额一致 |
| 删除不实承诺 | 工作室「专属支持」无任何承载 → 删除；「优先队列与批量导出」尚未实现 → 文案标注「排期中」 |
| 落地页定价卡 | 原先写的是第三套口径（工作室「面议/按席位/成员与角色权限/批次排产/私有题材模板」、创作者「优先任务队列」）→ 全部改为与限额一致；工作室价格由「面议」改为 **¥199/月**（与 `billing.md` 及代码一致） |
| 连带修正 | `smoke.mjs` 里写死的「整卷 5 章」与「重复触发必然 0 章」在 4 章/天 下必然失败 → 改为配额无关的断言（本轮排到的章节全成功、章节号无重复）；`chapter-admin` 集成测试账号切到工作室档并在用例间重置额度台账 |

### 0.3 本轮变更（2026-10-24，用户端记忆闭环）

| 项 | 内容 |
|---|---|
| 摘要人工编辑 | 新增 `PATCH /chapters/:id/summary`：1–600 字 + 内容过审 + `updatedAt` 乐观锁（0 行 → 409 `conflict`）；写入即 `summary_stale=0`。后台重算用的是 `updated_at` 条件更新，因此**不会覆盖作者的手改结果**（集成测试固化） |
| 全书记忆总览 | 新增 `GET /books/:id/memory`（只回摘要字段，不回正文）+ 前端 `/app/books/:id/memory`：按卷折叠、stale 高亮、只看待更新、摘要搜索、一键跳工作台修正 |
| 前端健壮性 | `request()` 增加 20 秒超时，并把网络层失败归一成 `ApiError(0)`；新增 `errorText()` 统一中文文案，工作台不再把 "Failed to fetch" 直接渲染给作者 |
| 书架一致性 | 封面配色改为按书 id 稳定哈希（切换排序/搜索不再变色）；建书上限不再由前端硬编码兜底，改由服务端裁决 |
| 首屏体积 | 5 个重页面改路由懒加载；recharts 取消手动分包（手动分包会让入口 modulepreload 377 KB），改为随指标页按需加载 |
| 测试 | 新增 17 例（摘要编辑 6、记忆总览 2、前端纯函数 9），全量 201 例 / 28 文件通过，typecheck 0 error，web build 成功 |

### 0.2 本轮变更（2026-10-24，生产化六项）

| 项 | 内容 |
|---|---|
| 内容安全 | `moderation.ts` 统一入口 + 阿里云适配器 + 关键词兜底；输入/输出四类场景过审；超时降级不阻塞创作；`moderation_logs` 只存哈希与分类 |
| AI 标识 | `ai-label.ts`（aigc-v1）；TXT/DOCX 显式声明 + 机器可读块 + 响应头；`chapters.ai_generated/ai_label_version/ai_model` 留痕 |
| 邮件 | `mailer.ts` 支持 `console/smtp/memory`；`mail_outbox` + 15 秒 worker + 1/5/30 分钟退避；四类模板（验证/重置/任务完成/支付收据） |
| 可观测 | Sentry 前后端 + `withMonitor` Cron；`beforeSend` 剥离请求体/Cookie/长文本；健康检查含审核、Sentry、邮件通道与积压 |
| 导出 | 统一 `export/book-export.ts`；`format=txt / docx`；DOCX 含封面、目录域、标题层级、页脚页码与核心属性；并发与字符上限保护 |
| 支付 | 服务端价目表、微信 API v3 Native 下单/查单、回调原始体验签 + AES-256-GCM 解密、条件更新幂等履约、15 分钟关单、到期 3 天宽限降级；`billing:reconcile` 与 `db:metrics` 巡检 |
| Postgres | 暂缓期：WAL + `busy_timeout=5000` + `synchronous=NORMAL` + 每日 `PRAGMA optimize`；单写约束；恢复阈值与 runbook 见 `docs/postgres-migration.md` |

> 仍需人工完成的外部依赖（微信商户资质、SMTP 域名验证、Sentry 项目、法务终审、首笔真实支付、支付恢复演练）已整理为第八章的 H1–H6，可按顺序逐项执行。
> 用户端 P0/P1 与可落地 P2 已完成，剩余 3 项产品决策见第九章。

### 0.1 本轮变更（2026-10-24，新建书可靠性）

| 项 | 内容 |
|---|---|
| canon 异步 | `POST /books/:id/plan` 默认返回 202 `{jobId, reused}`，只入队不阻塞；`?sync=1` 或 `CANON_ASYNC=0` 保留旧同步 200 作为回滚开关 |
| 任务恢复 | 新增 `jobs.error_code`（llm_auth / llm_rate_limit / llm_timeout / llm_upstream / llm_empty / canon_invalid / book_missing / interrupted）；`GET /books/:id` 返回 `canonJob`；SSE 断线后 `useJobStream` 每 3 秒轮询兜底 |
| 失败处置 | 失败卡展示可操作原因，提供「重试生成 / 返回修改 / 删除这本书」；删除立即释放方案额度，不自动删除书 |
| 草稿治理 | `draft-cleanup.ts` 只清理超过 24 小时、无 canon、无排队/运行中任务的 planning 书（条件删除防并发误删）；`DRAFT_CLEANUP_DRY_RUN=1` 只统计；书架展示「设定未完成」+ 继续/删除入口 |
| 建书幂等 | `books.client_token` + 部分唯一索引 `(user_id, client_token)`；同 token 重复/并发提交返回同一本书且不消耗额度 |
| 回退编辑 | canon 前允许改书名/题材/平台/主题/核心设定/章数/每卷章数/每章字数；canon 后建书字段仅书名，人物与铁律改走设定卡编辑（新建页预览步骤或书籍详情页）；canon 任务运行中返回 409 `canon_running` |
| 篇幅与卷数 | 预设 20/5/2000、600/20/2200、1000/25/2300；有效每卷章数 = `min(提交值, 方案上限)`（试用 3），Step 2/3 的卷数、章节范围与文案全部按有效值展示；`ensureVolume` token 预算 2200 → 4000，缺失章节用确定性兜底补齐 |
| 前端体验 | 本地草稿 500ms 防抖保存、24 小时 TTL、刷新恢复；未绑定 Key 显示演示模式横幅；输入边界与服务端 zod 对齐并做失焦钳制与行内提示 |
| 测试 | 新增 `canon-job.integration.test.ts`（10 例）、`draft-cleanup.test.ts`（7 例）、`canon.test.ts`（12 例）、`newBookValidation/newBookDraft`（11 例）；全量 129 例 / 14 文件通过，typecheck 0 error，web build 成功 |

**验收与回滚**：异步任务成功后才写 `canon_json/volumes_json` 并置 `status='ready'`，失败书保持 planning；`recoverStaleJobs` 同时收敛 queued/running 并写 `interrupted`。异常时设置 `CANON_ASYNC=0` 回退同步生成；人工清理可先用 `DRAFT_CLEANUP_DRY_RUN=1` 观察数量。

---

## 一、结论摘要

| 维度 | 状态 | 判断依据 |
|---|---|---|
| 接口完整性 | ✅ | 55 个端点覆盖注册（手机号唯一）→设定卡（可编辑）→建卷（蓝图可编辑）→逐章/整卷生成→审稿→改稿（防并发/记忆刷新）→重生成/删除→版本→记忆（可编辑/总览）→导出→订阅支付 |
| 数据存储 | ✅ | SQLite 单文件 + 18 张表（新增 `orders`/`billing_events`/`mail_outbox`/`moderation_logs` 等）+ 外键级联 + 唯一约束；备份/校验脚本就绪 |
| 记忆存储 | ✅ | 改稿/回滚置 `summary_stale` 并异步重算，生成前对近 3 章做 stale 补偿；摘要可查看、可重算、**可人工编辑**，并有全书总览 |
| 三者联动 | ✅ | 记忆写入覆盖生成、重生成、人工改稿、回滚四条路径；stale 标记作为最终一致性兜底 |
| 定价与配额 | ✅ | 14 天试用、免费每天 1 章、导出前每章可重生成 1 次、创作者每书每天 4 章；限额只有 `plans.ts#PLAN_LIMITS` 一个事实源，售卖文案由它派生；配额按东八区自然日预留/释放 |
| 前端可用性 | ✅ | 定价文案、注册手机号、设置试用状态、书架/详情页配额提示、章节删除与单章重生成入口、摘要编辑与记忆总览均已接页面；重页面已按路由懒加载 |
| 测试保障 | ✅ | 202 例测试（28 文件）全通过、typecheck 0 error；smoke 断言已改为配额无关（本轮未复跑，需 API 已启动 + 演示账号） |

---

## 二、后端接口清单与完成状态

### 2.1 端点总览（55 个）

| 模块 | 端点数 | 端点 | 状态 |
|---|---|---|---|
| 认证 `auth` | 7 | `POST /register`、`/login`、`/logout`、`/verify-email`、`/forgot-password`、`/reset-password`、`GET /me` | ✅ |
| 账号 `me` | 8 | `GET /notifications`、`POST /notifications/read`、**`POST /notifications/:id/read`**、**`PATCH /preferences`**、**`POST /accept-terms`**、`POST /verification-email`、`GET /export`、`DELETE /` | ✅ |
| 凭据 `credentials` | 3 | `PUT /`、`DELETE /`、`POST /test` | ✅ |
| 书籍 `books` | 13 | `GET /`、`POST /`、`GET /:id`、`PATCH /:id`、`DELETE /:id`、`POST /:id/plan`、`POST /:id/generate`、**`POST /:id/generate-next`**、`GET /:id/metrics`、`GET /:id/export`、**`PATCH /:id/canon`**、**`PATCH /:id/volumes/:volumeIndex`**、**`GET /:id/memory`** | ✅ |
| 章节 `chapters` | 13 | `GET /:id`、`PATCH /:id`、`GET /:id/versions`、`GET /:id/versions/:no`、`POST /:id/rollback`、`POST /:id/rewrite`、`POST /:id/approve`、**`POST /:id/reject`**、`POST /:id/feedback`、**`DELETE /:id`**、**`POST /:id/regenerate`**、**`POST /:id/summary`**、**`PATCH /:id/summary`** | ✅ |
| 任务 `jobs` | 3 | `GET /`、`GET /:id`、`GET /:id/events`（SSE） | ✅ |
| 留资 `leads` | 1 | `POST /` | ✅ |
| 支付 `billing` | 6 | `GET /plans`、`POST /orders`、`GET /orders`、`GET /orders/:id`、`POST /wechat/notify`、`POST /orders/:id/mock-pay`（仅本地） | ✅ |
| 健康 `health` | 1 | `GET /api/health` | ✅ |

### 2.2 边界接口补齐情况

| 能力 | 端点 | 后端 | 前端 | 说明 |
|---|---|---|---|---|
| 删除章节 | `DELETE /chapters/:id` | ✅ | ✅ 详情页章节行「删除」+ 二次确认 | 级联删版本链，显式清 `feedback`；删除后重跑整卷只补该章 |
| 单章重新生成 | `POST /chapters/:id/regenerate` | ✅ | ✅ 详情页与工作台「重生成」入口 | 异步任务 + SSE；覆盖正文并追加版本，历史版本可回滚 |
| 设定卡编辑 | `PATCH /books/:id/canon` | ✅ | ✅ 新建页预览步骤「编辑人物」+ 书籍详情页「编辑设定卡」 | 校验 worldview/main_line/主角 ≥2/铁律 ≥3，不合法返回 422 `canon_invalid`（列出具体缺项）；设定卡未建立时该端点一并完成 planning→ready 与卷结构写入，用于人工补齐模型半成品 |
| 卷蓝图编辑 | `PATCH /books/:id/volumes/:volumeIndex` | ✅ | ✅ 书籍详情页「编辑蓝图」 | 可改卷标题/主题/卷末钩子/`chapterPlan`；章号越界 400，卷未生成 404 |
| 摘要人工编辑 | `PATCH /chapters/:id/summary` | ✅ | ✅ 工作台「记忆」页签「编辑摘要」 | 1–600 字 + 内容过审（422 `content_rejected`）+ `updatedAt` 乐观锁（409）；写入即清 stale |
| 全书记忆总览 | `GET /books/:id/memory` | ✅ | ✅ 详情页「查看全书摘要」→ `/app/books/:id/memory` | 只回摘要字段（600 章仍为百 KB 级）；按卷折叠、stale 高亮、搜索与跳转修正 |

### 2.3 接口级缺陷修复记录（2026-10-23）

| 缺陷 | 修复方式 | 验证 |
|---|---|---|
| 记忆不随改稿刷新 | `PATCH /chapters/:id` 将 `summary_stale` 置 1，`setImmediate` 异步重算摘要；`POST /chapters/:id/summary` 提供手动重试；生成前 `refreshStaleWindow()` 对近 3 章 stale 摘要做同步补偿 | 集成测试「改稿后的记忆刷新」2 例 |
| 回滚不刷新记忆 | `POST /:id/rollback` 同样置 stale 并调度重算，响应返回 `updatedAt` / `summaryStale` | 同上（共用手动刷新用例） |
| 失败原因无明细 | `jobs.failures` 存 `[{chapterIndex, message, at}]`（保留最近 20 条），整卷逐章失败即追加；`GET /jobs/:id` 与 SSE 快照返回 `failures` | 集成测试「任务失败明细」 |
| 并发编辑无乐观锁 | `PATCH /chapters/:id` 接受 `updatedAt` 基线，条件更新 0 行返回 409 `conflict`（附 `currentUpdatedAt`）；不带基线视为强制覆盖 | 集成测试「章节保存乐观锁」 |

**仍存在的边界**：

| 缺口 | 说明 |
|---|---|
| 长程记忆缺失 | 仍只有近 3 章滑动窗口，无卷级摘要与角色状态表 |

---

## 三、数据存储的具体类型与结构

### 3.1 存储类型

| 项 | 实现 |
|---|---|
| 数据库 | **SQLite**（Node 内置 `node:sqlite` 的 `DatabaseSync`，同步 API），单文件 |
| 文件位置 | `config.dbPath`，默认 `<repo>/.data/novel.db`；生产容器内 `/app/.data/novel.db`，宿主机 `deploy/data` 卷挂载 |
| 连接级 PRAGMA | `journal_mode = WAL`（读写并发）、`foreign_keys = ON`、`busy_timeout = 5000`、`synchronous = NORMAL`、`wal_autocheckpoint = 1000`；启动与每日执行 `PRAGMA optimize` |
| 主键 | 应用层 `randomUUID()` 生成 TEXT |
| 时间 | ISO-8601 字符串（TEXT），UTC 存储 |
| 结构化字段 | JSON 序列化后存 TEXT（无 JSONB、无数组类型） |
| 访问层 | `db.ts` 的 `one/many/exec`（同步）+ `data/` 下的 `DataStore` 异步适配（当前仅 auth/leads 走适配层） |
| 迁移方式 | 启动时 `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... ADD COLUMN` 包裹 try/catch 的轻量迁移；**无 migration 文件、无版本表** |
| 备份 | `VACUUM INTO` 在线快照 + `db:verify` 完整性校验 |

### 3.2 表结构（核心 13 张）

| 表 | 作用 | 关键字段 | 约束/关联 |
|---|---|---|---|
| `users` | 账号 | id, email, name, password_hash, plan, email_verified_at, created_at | email UNIQUE |
| `api_keys` | 用户国内厂商 API Key 密文 + 当前厂商/模型 | user_id(PK), cipher, last4, provider, model, status, updated_at | → users CASCADE |
| `books` | 书籍与全局设定 | id, user_id, title, genre, platform, topic, core_setting, status, total_chapters, volume_size, words_per_chapter, **canon_json**, **volumes_json** | → users CASCADE |
| `volumes` | 分卷蓝图 | id, book_id, volume_index, title, theme, cliffhanger, **chapter_plan(JSON)**, status | UNIQUE(book_id, volume_index) |
| `chapters` | 章节正文与记忆 | id, book_id, volume_index, chapter_index, title, content, word_count, **summary**, status, qc_json, review_json, metrics_json, rounds, human_edited | UNIQUE(book_id, chapter_index) |
| `chapter_versions` | 版本链 | id, chapter_id, version_no, source(ai/ai_demo/human/rollback), content, word_count, note | UNIQUE(chapter_id, version_no) |
| `jobs` | 生成任务 | id, user_id, book_id, type, volume_index, status, total/completed/failed, stage, message, error | 部分唯一索引：`(book_id, volume_index, type) WHERE status IN ('queued','running')` |
| `notifications` | 站内通知 | id, user_id, kind, title, body, read | → users CASCADE |
| `llm_calls` | 模型调用台账 | id, user_id, job_id, chapter_index, model, prompt_chars, completion_chars, latency_ms, ok | 无外键（应用层清理） |
| `events` | 行为埋点 | id, user_id, name, props(JSON) | 无外键 |
| `feedback` | 章节评价 | id, user_id, chapter_id, verdict, reason | 无外键 |
| `leads` | 落地页留资 | id, email, company, name, source | email UNIQUE |
| `auth_tokens` | 一次性令牌 | id, user_id, kind, token_hash(sha256), expires_at, used_at | → users CASCADE，token_hash UNIQUE |

> 生产化新增的 5 张表：`generation_logs`（额度台账）、`orders`（支付订单）、`billing_events`（履约审计）、`mail_outbox`（发件箱）、`moderation_logs`（审核留痕，只存哈希）。字段与索引以 `apps/api/src/db.ts` 为准。

### 3.3 存储设计的三个特征

1. **JSON 列承担半结构化数据**：`canon_json`（世界观/角色/铁律）、`chapter_plan`（章号→任务）、`qc/review/metrics_json`、`events.props`。查询不依赖 JSON 内部字段，只整块读写。
2. **幂等靠唯一约束而非事务锁**：`UNIQUE(book_id, chapter_index)` + `ON CONFLICT DO NOTHING`，重复触发同一卷不会产生重复章节。
3. **事务按需使用**：章节与 v1 版本仍是两条独立 `exec`，进程在中间崩溃会留下"有章节无版本"的状态（下次生成会补写 v1）；支付履约与到期更新已用 `db.ts#transaction()`（`BEGIN IMMEDIATE`）保证原子性。

---

## 四、小说记忆存储：机制与关键流程

### 4.1 三层记忆模型

| 层 | 存储位置 | 内容 | 生命周期 | 注入方式 |
|---|---|---|---|---|
| **L1 全局设定（硬约束）** | `books.canon_json` | 世界观、力量体系、主角团/反派档案、主线目标与阶段、铁律、行为准则、金手指账本、基调 | 建书后生成一次，**可经 `PATCH /books/:id/canon` 编辑**（不回溯改写已生成章节） | `canonSlim()` 压缩后整块注入；`castFor()` 选 2–3 名角色档案；`redlineFor()` 拼红线；`ledgerFor()` 拼账本 |
| **L2 卷级蓝图（中程计划）** | `volumes.chapter_plan`（JSON） | `{ "12": "本章任务", ... }` 逐章分工、卷主题、卷末悬念 | 首次生成该卷时由 `ensureVolume` 产出并写回，**可经 `PATCH /books/:id/volumes/:no` 编辑** | 取当前章任务拼进 `【本章细纲】` |
| **L3 章级摘要（近程记忆）** | `chapters.summary` | 150–250 字客观摘要：关键事件、人物状态变化、伏笔 | 每章生成结束时写入 | 取 `chapter_index < 当前` 的**最近 3 章**，拼成 `ch1：…\nch2：…` 注入 |

### 4.2 生成一章的完整时序

```
generateChapter()
 ├─ 读 canon_json                          （L1）
 ├─ 读 volumes.chapter_plan                （L2）
 ├─ SELECT summary ... LIMIT 3             （L3，倒序取 3 再 reverse）
 ├─ buildChapterPrompt()  ← 设定 + 角色 + 前文记忆 + 细纲 + 任务 + 红线 + 字数
 ├─ callLlm 生成正文（无 Key 走 mock）
 ├─ runQc() 硬门（字数/AI 套话/禁意象/引号外"我"）
 ├─ 循环 ≤3 次：buildReviewPrompt → parseReview → decide()
 │    └─ 不过则 buildRewritePrompt 重写（最多 2 轮）
 ├─ buildSummaryPrompt(最终正文) → parseSummary → title + summary
 └─ 落库 chapters（ON CONFLICT DO NOTHING）+ 首次写 chapter_versions v1
```

关键代码位置：

```234:256:novel-saas/apps/api/src/generation.ts
  const prev = many<{ summary: string; chapter_index: number }>(
    'SELECT summary, chapter_index FROM chapters WHERE book_id = ? AND chapter_index < ? ORDER BY chapter_index DESC LIMIT 3',
    book.id, chapterIndex,
  ).reverse();
  const prevSummaries = prev.length ? prev.map((row) => `ch${row.chapter_index}：${row.summary}`).join('\n') : '无';
```

```304:322:novel-saas/apps/api/src/generation.ts
  const summaryResult = await callLlm({ ... prompt: buildSummaryPrompt(text) ... });
  const parsedSummary = parseSummary(summaryResult.content, `第${chapterIndex}章`);
  ... INSERT INTO chapters (... summary, ...) ON CONFLICT (book_id, chapter_index) DO NOTHING
```

### 4.3 记忆链路的断点与现状

| 断点 | 现状 |
|---|---|
| **① 改稿不刷新摘要** | ✅ 已修复：保存/回滚置 `summary_stale=1` → 异步重算 → 生成前对近 3 章做 stale 补偿；人工可在工作台「记忆」标签重算 |
| ② 只有 3 章滑动窗口 | ⚠️ 未变：`LIMIT 3`，无卷级摘要、无角色状态表、无伏笔台账 |
| ③ 记忆不可见 / 不可改 | ✅ 已修复：工作台「记忆」页签可查看摘要与 stale 状态、可重算、**可人工编辑**；详情页可进全书「记忆总览」批量排查 |
| ④ 记忆与正文可能冲突 | ⚠️ 未变：摘要仍由模型生成，无一致性校验；stale 机制只保证"新"，不保证"对"（人工编辑是当前的兜底手段） |

> 2026-10-24 补充：断点 ①③ 已修复。人工编辑摘要后写入 `updated_at`，后台重算的条件更新会自动失效，因此手改不会被并发重算覆盖。记忆链路剩余工作集中在"长程化"（卷级摘要与角色状态表）。

---

## 五、三者关联关系与完成状态

### 5.1 调用链路

```
前端
  │  REST/SSE
  ▼
路由层（49 端点）
  │  ├─ 鉴权：requireAuth → 查 users
  │  ├─ 写操作：exec/one/many（同步 SQLite）
  │  └─ 生成：enqueueVolume / enqueueChapter → jobs 表 → setImmediate 队列
  ▼
generation.ts（记忆的唯一写入方之一）
  ├─ 读记忆：canon_json + chapter_plan + 近 3 章 summary
  ├─ 调模型：llm.ts → llm_calls 台账
  ├─ 质检：packages/engine（纯函数）
  └─ 写记忆：chapters.summary + chapters + chapter_versions
  ▼
SQLite（WAL，18 表）
  └─ 备份：VACUUM INTO → db:verify
```

### 5.2 状态矩阵

| 能力 | 接口 | 存储 | 记忆 | 综合 |
|---|---|---|---|---|
| 注册/登录/找回密码 | ✅ | ✅ | — | ✅ 完成 |
| 建书 + 生成设定卡 | ✅ | ✅ canon_json | ✅ L1 写入 | ✅ 完成 |
| 建卷/生成整卷 | ✅ | ✅ volumes/jobs | ✅ L2 写入 | ✅ 完成 |
| 单章生成 + QC + 重写 | ✅ | ✅ chapters/versions | ✅ L3 读 + 写 | ✅ 完成 |
| 人工改稿 | ✅ | ✅ 版本链 + 乐观锁 | ✅ 自动重算摘要（stale → 后台刷新） | ✅ 完成 |
| 回滚 | ✅ | ✅ 版本链 | ✅ 自动重算摘要 | ✅ 完成 |
| 单章重生成 | ✅ | ✅ 覆盖正文 + 追加版本 | ✅ 生成时重算 summary 并清 stale | ✅ 完成 |
| 删除章节 | ✅ | ✅ 级联删版本链 | ✅ 删后重跑只补该章 | ✅ 完成 |
| 修改设定卡 | ✅ | ✅ canon_json | ✅ L1 可改，仅影响后续章节 | ✅ 完成 |
| 修改卷蓝图 | ✅ | ✅ volumes.chapter_plan | ✅ L2 可改，仅影响后续章节 | ✅ 完成 |
| 查看/重算/编辑记忆 | ✅（查看/重算/编辑） | ✅ 已存 | ✅ stale 可见，可重算，可人工修正措辞 | ✅ 完成 |
| 并发保存 | ✅ 409 冲突 | ✅ 条件更新 | — | ✅ 完成 |
| 任务失败排障 | ✅ `failures` 明细 | ✅ jobs.failures | — | ✅ 完成（详情页已展示） |
| 导出 | ✅ TXT / DOCX | ✅ | — | ✅ 完成（含 AI 标识与响应头） |

### 5.3 完成度判定

| 层面 | 判定 |
|---|---|
| **接口层** | 55 端点，核心闭环、边界能力、2.3 的 4 项缺陷、定价配额与订阅支付全部落地；剩余缺口只有长程记忆，约占设计面 2% |
| **前端层** | 主链路可用；选题材/建书/设定卡人物编辑与人工补齐、卷蓝图编辑、记忆查看/重算/编辑与全书总览、冲突处置、失败明细、试用/配额提示、章节删除与单章重生成均已接页面；重页面按路由懒加载 |
| **存储层** | 满足当前单机规模；缺 migration 版本管理；资金/履约已有 `transaction()`，其余写入按单条语句执行；并发写已有应用层乐观锁 |
| **记忆层** | 写链路覆盖生成、单章重生成、人工改稿、回滚与人工编辑；stale 标记 + 生成前补偿保证"记忆不落后于正文"；仍缺长程记忆 |

---

## 六、建议补齐顺序

### 6.1 待补齐

| 优先级 | 事项 | 理由 |
|---|---|---|
| ~~P2~~ **已完成** | ~~卷级摘要表 + 角色状态表（长程记忆）~~ → 2026-10-27 已实现：`volume_summaries`（卷级概要，跨卷防重演）+ `character_states`（人物状态时间线，逐卷一行，差异注入并注入审稿） | 支撑 20 卷以上的书 |
| **P2** | 生成队列外置（BullMQ + Redis）、限流外置 | 多实例部署的前提 |

> 2026-10-27 补充：进程内调度已补上**全局并发上限 + 按方案优先队列 + 重启后恢复排队任务**（见 0.14），但仍是单进程实现——多实例部署前必须外置。

---

## 七、定价与配额落地（2026-10-23）

### 7.1 方案口径

| 方案 | 价格 | 书数 | 每本每天章数 | 每卷章数上限 | AI 重生成 | 试用 |
|---|---|---|---|---|---|---|
| 试用 | ¥0 | 1 本 | 1 章（东八区自然日） | 3 章 | 每章 1 次，导出后关闭 | 注册起 14 天 |
| 创作者 | ¥39/月 | 3 本 | 4 章 | 18 章 | 不限 | 无 |
| 工作室 | ¥199/月 | 6 本 | 6 章 | 30 章 | 不限 | 无 |

> 2026-10-25 调整：创作者 6 章/30 章 → 4 章/18 章；工作室 99 本/不限 → 6 本/6 章（原售卖文案写 20 本/每天 20 章，与执法口径不符，已一并收口）。
> **限额只有 `apps/api/src/plans.ts#PLAN_LIMITS` 一个事实源**：应用内购买弹窗的权益文案由它派生（`billing/plans.ts`），落地页定价卡与本文档必须与之一致；建书/改设定时按 `min(提交值, 上限)` 收敛。

- 试用到期：禁止新建书籍、生成/重生成章节、canon 与局部重写；保留阅读、手动改稿、版本回滚、审稿报告、TXT / DOCX 导出。
- 工作室档承诺的「优先队列与批量导出」**已于 2026-10-27 实现**（见 0.14）：任务调度带全局并发上限与按方案优先；批量导出一次打包多本为 zip。售卖文案同步改为陈述能力。
- 手机号：新注册必填，11 位格式 + 数据库唯一；仅唯一校验，不做短信验证；登录仍用邮箱，历史账号 `phone` 可为 NULL。
- 额度按「入队预留 → 成功确认 / 失败释放」记账，避免并发点击绕过；整卷生成按当日剩余额度截断。

### 7.2 实现落点

| 层 | 改动 |
|---|---|
| 数据 | `users.phone`、`users.trial_ends_at`；`books.exported_at`；新表 `generation_logs(id,user_id,book_id,chapter_index,kind,day,job_id,status,created_at)` + 3 个索引；老 trial 账号回填注册时间 + 14 天 |
| 后端 | 新增 `plans.ts`（限额/试用状态）、`quotas.ts`（额度预留与释放）；注册手机号唯一；`POST /books/:id/generate-next`；整卷生成截断；重生成规则；导出留痕；`GET /books/:id` 返回 `quota`；`/auth/me` 返回手机号与试用状态 |
| 前端 | 定价页免费/创作者文案与页脚；注册页手机号；设置页手机号与试用剩余；书架建书上限；书籍详情页按方案切换「生成下一章 / 生成本卷 / 试用已结束」并显示当日额度；工作台到期后隐藏 AI 重写 |
| 测试 | 新增 `plan-limits.integration.test.ts` 14 例；改造主链路与章节运维测试账号为 creator；全量 83 例 / 9 文件通过 |

### 7.3 未做 / 后续

| 事项 | 说明 |
|---|---|
| 手机号归属验证 | 按确认口径只做格式 + 唯一；如需真正防批量注册，需接入短信验证码服务 |
| ~~优先队列与批量导出~~ | **2026-10-27 已实现**：`job-queue.ts`（全局并发上限 + 按方案优先 + 重启续跑）、`POST /books/export-batch`（工作室档，zip 打包）、**书架页入口**（格式选择 + 打包中状态；浏览器实测下载到合法 zip）。批量导出/优先队列**前端入口**已补齐 |

---

## 八、人工任务执行方案

> 本章只覆盖**必须由人完成**的六项外部依赖，与 `docs/manual-tasks.md` 的 M16–M18 保持同一口径。
> `H1–H6` 是执行编号，`M` 编号是原始任务编号：操作命令以对应 M 条目与专题文档为准，本章补齐负责角色、前置依赖、材料凭据、执行顺序、完成判定、失败回退、归档方式与上线影响。
> 时间以 `T` 日（启动日）相对表示，`T+0` 即开工当天；外部资质按工作日计，其余按自然日计。
> 六项全部完成前，平台可以继续内测与创作，但**不得开放真实收款与公开上线**。

### 8.1 总览矩阵与执行顺序

**角色代码**（同一人可身兼多角色，文档只记角色不记人名）：

| 角色 | 职责范围 |
| --- | --- |
| `PO` 项目/运营负责人 | 对外申请、合同与资质材料、进度台账、验收签字、发布决策 |
| `BE` 后端开发 | 环境变量与证书配置、接口联调、日志与数据核对、缺陷修复 |
| `OPS` 运维 | 域名/HTTPS/防火墙、DNS 记录、Sentry 与告警、备份与演练环境 |
| `LEGAL` 法务 | 协议与 AI 标识文案终审、申诉流程确认、合规口径签字 |
| `FIN` 财务 | 对公账户、结算账户、退款与对账确认 |

**六项总览**：

| 编号 | 事项 | 负责角色 | 前置依赖 | 预计耗时 | 阻塞等级 | 对应 manual-tasks |
| --- | --- | --- | --- | --- | --- | --- |
| H1 | 微信商户资质与证书办理 | `PO` 主责，`BE`/`OPS`/`FIN` 配合 | 营业执照、法人身份、对公账户、已备案域名与 HTTPS | 3–10 个工作日（资质）+ 0.5 天配置 | **P0** 阻塞真实收款 | M18 前半 |
| H2 | SMTP 域名验证 | `OPS` 主责，`BE` 配合 | 可管理 DNS 的域名、发信服务商账号 | 1–3 天（DNS 生效） | P1 阻塞找回密码与支付收据 | M17 |
| H3 | Sentry 项目创建 | `OPS` 主责，`BE` 配合 | Sentry 账号（SaaS 或境内自建）、前后端 release 规范 | 0.5–1 天 | P1 阻塞支付上线 | M12，关联 M19 |
| H4 | 法务终审 AI 标识文案 | `LEGAL` 主责，`PO`/`BE` 配合 | 现有协议页面、`docs/compliance.md`、导出样例 | 2–5 天（含一轮修改） | **P0** 合规门槛 | M14、M16 |
| H5 | 首次真实小额支付联调 | `BE` 主责，`PO`/`FIN` 配合 | H1、H2、H3 全部完成；测试账号与小额预算 | 0.5 天 | **P0** 阻塞开放购买 | M18 后半 |
| H6 | 支付恢复演练 | `BE` 主责，`OPS`/`FIN` 见证 | H5 通过；Sentry 告警可用；对账脚本可执行 | 0.5–1 天 | P1 未通过则支付保持灰度 | M18 收尾，关联 M11 |

**建议执行顺序**：

```text
T+0      H1 提交入驻与类目申请 ─┐
         H4 送法务终审 ─────────┤（两项外部等待最长，第一天必须启动）
         H2 申请发信服务 ───────┤
         H3 创建 Sentry 项目 ───┘
T+1～T+3 H2 配 SPF/DKIM/DMARC；H3 配 Cron 与告警；H4 第一轮意见
T+3～T+7 H1 资质/类目审核 → 配证书与回调 → H4 定稿 → 部署新版本
T+7～T+10 H5 首笔真实小额支付（必须等 H1/H2/H3 全部就绪）
T+10～T+12 H6 支付恢复演练 → 归档 → 开放购买
```

**相对时间表与里程碑**：

| 阶段 | 时间 | 并行事项 | 里程碑/产出 |
| --- | --- | --- | --- |
| A 启动 | `T+0` | H1 提交、H2 申请、H3 建项目、H4 送审 | 四份申请/工单号可查 |
| B 配置 | `T+1～T+3` | H2 DNS 生效、H3 告警就绪、H4 首轮意见 | 邮件可送达、Sentry 可见事件 |
| C 等待与定稿 | `T+3～T+7` | H1 审核中、H4 改稿定稿 | 法务书面确认、商户号下发 |
| D 支付联调 | `T+7～T+10` | H1 证书配置、H5 首笔支付 | 沙箱/真实小额支付跑通、对账 0 差异 |
| E 演练与上线 | `T+10～T+12` | H6 六场景演练、归档 | 演练报告签字、开放购买入口 |

**关键路径与边界**：

- H1 的 3–10 个工作日是唯一硬等待；H4 的法务意见可能触发一次文案版本发布（预留 2–5 天）。两者必须在 `T+0` 启动。
- H2、H3 与 H1 完全并行；H2 的 DNS 生效通常 24–72 小时，建议第一天就提交记录。
- H5 必须串行在 H1 之后，且要求 H2（收据邮件）、H3（回调失败告警）已就绪；缺一项则只做 sandbox/mock 验证，不开放真实购买。
- H6 依赖 H5 产生的真实订单样本与 H3 的告警通道；不能只用 mock 订单演练。
- 若 `T+10` 资质仍未下发：H2/H3/H4 照常完成，H5/H6 顺延，支付入口保持关闭，**不要**用个人收款码或第三方代收过渡。
- 每项完成后在 `docs/manual-tasks.md` 对应条目标记 `☑` 与日期，并在 8.8 的台账中登记；未登记视为未完成。

### 8.2 H1 微信商户资质与证书办理

**负责角色**：`PO` 主责（入驻、类目、合同、对外沟通）；`BE` 负责证书配置与联调；`OPS` 负责域名、HTTPS 与回调可达；`FIN` 负责对公账户与结算信息。

**前置依赖**：

- 营业执照主体与站点运营主体一致；法人身份证在有效期内；对公账户可正常收款。
- 域名已完成 ICP 备案且 HTTPS 有效；微信要求回调为 `https://` 且不带端口。
- 已认证的服务号/小程序 AppID，并与商户号完成绑定。
- H4（法务）不阻塞 H1 申请，但**公开收款前必须完成**。

**所需材料与凭据**：

| 材料/凭据 | 用途 | 保管要求 |
| --- | --- | --- |
| 营业执照、法人身份证、对公账户信息 | 商户入驻与结算 | 仅上传商户平台，文档只记主体名称 |
| 商户号 `WECHAT_MCH_ID` | 下单与查单 | 文档可记后四位 |
| AppID `WECHAT_APP_ID` | 绑定商户号 | 文档可记前四位 |
| API 证书 `apiclient_key.pem` + 序列号 `WECHAT_MCH_SERIAL_NO` | API v3 请求签名 | 私钥只进密钥库；文档记序列号后四位 |
| APIv3 密钥 `WECHAT_API_V3_KEY`（32 字节） | 回调 resource 解密 | 只进密钥库，丢失需重设 |
| 微信支付平台公钥 `WECHAT_PLATFORM_PUBLIC_KEY` | 回调验签 | 公钥可入配置，仍需防篡改 |
| 回调地址 `WECHAT_NOTIFY_URL` | 接收支付通知 | 固定为 `https://<域名>/api/billing/wechat/notify` |

**操作步骤**：

1. 在微信支付商户平台提交入驻：主体类型、经营类目选「虚拟服务/软件服务」，上传营业执照与法人信息。
2. 签约 **Native 支付**（扫码），确认费率与结算周期；记录签约回执号。
3. 申请 API 证书，下载 `apiclient_cert.pem` / `apiclient_key.pem`（私钥只可下载一次），记录证书序列号。
4. 设置 APIv3 密钥（32 位，避免特殊字符导致转义问题）；同时记录设置时间。
5. 获取微信支付平台公钥（注意区分「商户 API 证书」与「平台公钥」）。
6. 在商户平台绑定 AppID，确认 `AppID ↔ 商户号` 关系已生效。
7. 在部署环境注入 `WECHAT_APP_ID`、`WECHAT_MCH_ID`、`WECHAT_API_V3_KEY`、`WECHAT_MCH_SERIAL_NO`、`WECHAT_MCH_PRIVATE_KEY`、`WECHAT_PLATFORM_PUBLIC_KEY`、`WECHAT_NOTIFY_URL`，并确认 `PAYMENT_MOCK=0`。
8. 确认 Caddy/反代放行 `POST /api/billing/wechat/notify`，且该路径不经过会话鉴权；外网访问应返回业务错误（401/503）而不是 404。
9. 重启 API，用测试账号访问 `GET /api/billing/plans`，确认 `wechatConfigured=true`、`mock=false`。
10. 创建一笔测试订单（不支付），确认返回 `codeUrl`（`weixin://wxpay/...`），并观察 15 分钟后订单自动变为 `expired`。

**完成判定**：

- 商户号已生效、Native 产品已签约、AppID 绑定成功。
- `GET /api/billing/plans` 返回 `wechatConfigured: true` 且 `mock: false`。
- 测试订单能拿到 `codeUrl`，日志无 `wechat_order_failed`；未支付订单 15 分钟内自动关闭。
- 回调地址公网可达（非 404），且 `PAYMENT_MOCK` 在生产环境无效。

**失败与回退**：

- 类目审核不通过：按驳回原因补充「软件服务」说明或调整类目；期间支付入口保持关闭，用后台手动开通兜底。
- 证书序列号/私钥不匹配：重新下载证书并同步序列号；旧证书保留到新证书验证通过再销毁。
- APIv3 密钥遗忘：商户平台重设后同步环境变量；已履约订单不受影响，未解密的历史通知由对账补偿。
- 回调 404/超时：检查 Caddy 路由、`WEB_ORIGIN` 与中间件顺序，确认未被 `requireAuth` 拦截。
- 阻塞超过 10 个工作日：`PO` 升级商户平台客服，同时评估先上线「不含支付」的内测版本。

**记录与归档**：写入 `docs/ops/manual/M18-wechat-merchant-YYYYMMDD.md`，包含主体名称、商户号后四位、证书序列号后四位、类目、审核回执号、配置与验证时间、脱敏截图。私钥、APIv3 密钥、完整证书不得出现在文档、仓库、日志或聊天记录中。

**对后续开发与上线的影响**：H1 未完成时真实收款不可用，但 H2/H3/H4 可继续；H5/H6 必须等待。H1 完成后支付代码无需改动，仅需环境变量与证书；若更换运营主体，需重新走 H1 并重新配置回调与证书。

### 8.3 H2 SMTP 域名验证

**负责角色**：`OPS` 主责（DNS、服务商、告警）；`BE` 负责 `MAIL_*` 配置与 outbox 验证；`PO` 指定退信/投诉处理人。

**前置依赖**：域名 DNS 管理权限；发信服务商账号（阿里云邮件推送 / 腾讯云 SES / Resend 等）；建议使用独立发信子域（如 `mail.<domain>`）；生产域名与 HTTPS 已就绪。

**所需材料与凭据**：

| 材料/凭据 | 用途 | 保管要求 |
| --- | --- | --- |
| SPF / DKIM / DMARC 记录值 | 发信域认证 | 可记入文档，公钥可公开 |
| SMTP 主机、端口、加密方式 | 连接 | 文档可记主机与端口 |
| SMTP 用户名、授权码 | 发信认证 | 只进密钥库，文档记用户名 |
| `MAIL_FROM` | 发件人显示 | 可记入文档 |
| 退信/投诉处理邮箱 | 抑制与合规 | 可记入文档 |

**操作步骤**：

1. 在服务商创建发信子域，获取 SPF 与 DKIM 记录值。
2. 在 DNS 添加 SPF（`v=spf1 include:<服务商> ~all`）与 DKIM（selector 由服务商指定）；DMARC 先设 `p=none` 并填 `rua` 报告邮箱。
3. 在服务商控制台完成域名验证，等待 DNS 生效（`nslookup`/`dig` 检查 TXT）。
4. 创建发信地址，获取 SMTP 主机、端口、账号、授权码。
5. 注入 `MAIL_TRANSPORT=smtp`、`MAIL_HOST`、`MAIL_PORT`、`MAIL_SECURE`、`MAIL_USER`、`MAIL_PASS`、`MAIL_FROM`，重启 API。
6. 用新账号注册，确认 60 秒内收到验证邮件，链接可完成验证。
7. 连续发送 20 封测试邮件（注册/重置/任务完成/收据模板各若干），统计送达率与垃圾箱比例。
8. 检查 `/api/health`：`mail` 为 `smtp`，`mailBacklog` 为 0 或持续回落，`mailOldestMinutes` 不增长。
9. 触发一次「忘记密码」，确认重置邮件与链接可用；再确认同一任务重复完成只发 1 封。

**完成判定**：

- 注册后 60 秒内收到验证邮件；重置密码全流程可用。
- 20 封测试邮件送达率 ≥ 98%，且主要邮箱（至少 Gmail/QQ/163 各一）未进垃圾箱。
- SMTP 故障时注册仍返回 201，恢复后 outbox 在 5 分钟内补发。
- `/api/health` 的 `mail` 为 `smtp`，`mailBacklog` 不持续增长。
- 邮件头 `Authentication-Results` 显示 SPF 与 DKIM 通过。

**失败与回退**：

- DNS 未生效：先用 `MAIL_TRANSPORT=console` 维持内测，不开放「忘记密码」；DNS 生效后再切换。
- SMTP 认证失败/限流：检查授权码与发信地址，按收件域降低发送频率；必要时切换备用服务商（只改 `MAIL_*`）。
- 进入垃圾箱：复核 SPF/DKIM/DMARC，降低首日发送量并预热域名，清理硬退信地址。
- 邮件模板异常：保留 outbox 记录，修复模板后重放入队；不要在故障期清空 outbox。
- 服务商封禁：立即停发并切换备用通道；已入队邮件在恢复后自动重试，超过 5 次标记 `failed` 需人工重放。

**记录与归档**：写入 `docs/ops/manual/M17-smtp-domain-YYYYMMDD.md`，包含发信子域、服务商、DNS 记录截图、SMTP 主机端口、20 封测试统计、退信处理人、 `MAIL_FROM`。授权码不写入文档。

**对后续开发与上线的影响**：H2 未完成时注册与创作不受影响，但找回密码不可用、支付收据无法送达，H5 不能通过验收。上线后 SMTP 故障不阻塞业务，但 `mailBacklog > 50` 会触发告警；通知类邮件（任务完成）可降级，验证与重置邮件必须恢复后才能对外。

### 8.4 H3 Sentry 项目创建

**负责角色**：`OPS` 主责（项目、告警、通知渠道）；`BE` 负责 DSN 注入、release 与脱敏验证；`PO` 确认值班接收人。

**前置依赖**：Sentry 账号与组织（SaaS 需法务确认数据出境，否则用境内自建）；生产域名与发布流程；确定 release 规范（提交 SHA）。

**所需材料与凭据**：

| 材料/凭据 | 用途 | 保管要求 |
| --- | --- | --- |
| 后端 DSN `SENTRY_DSN` | 后端错误上报 | 可入部署环境，文档记后四位 |
| 前端 DSN `VITE_SENTRY_DSN` | 前端错误上报 | 构建时注入，文档记后四位 |
| `SENTRY_TRACES_SAMPLE_RATE` | 事务采样 | 建议 0.1 |
| `SENTRY_RELEASE` / `VITE_RELEASE` | 版本定位 | 使用提交 SHA |
| Auth Token（可选） | source map 上传 | 只进 CI Secret |
| Cron slug 与告警接收人 | 定时任务与通知 | 写入运维台账 |

**操作步骤**：

1. 创建 organization/project，区分 `production` 与 `staging` 环境。
2. 获取两个 DSN，分别注入后端与前端构建；`SENTRY_RELEASE`/`VITE_RELEASE` 使用提交 SHA。
3. 配置前端 source map 上传（仅上传、不公开），确认错误堆栈可读。
4. 创建 5 个 Cron monitor：`draft-cleanup`（1 小时）、`mail-worker`（15 秒）、`billing-orders`（5 分钟）、`expire-plans`（1 小时）、`db-optimize`（24 小时）。
5. 配置告警规则：5 分钟错误率 > 1%、API p95 > 2 秒、支付回调失败、审核降级、邮件积压 > 50。
6. 配置通知渠道（值班邮箱/群），确认至少两人可收到。
7. 在测试环境人为触发 500，确认 60 秒内可见事件且带 `requestId` 与 `release`。
8. 抽查事件载荷，确认检索不到 Key、Cookie、prompt、章节正文；检查面包屑已被过滤。
9. 停掉邮件 worker 或制造一次回调失败，确认 3 分钟内收到告警；恢复后确认告警自动关闭。

**完成判定**：

- 人为 500 在 60 秒内出现在 Sentry，tag 含 `requestId` 与 `release`。
- 6 类敏感字段抽查为 0 命中（Key、Cookie、Authorization、prompt、正文、邮箱授权码）。
- 5 个 Cron monitor 均为 active 且最近一次 check-in 正常。
- 四类告警可触发、可送达；Sentry 不可用时业务请求耗时无明显增加。

**失败与回退**：

- 数据出境未获批准：改用境内自建 Sentry，或清空 DSN 使全部 no-op；不得私自上线 SaaS 版。
- 事件量/成本过高：错误保持全采，事务采样降到 0.05；对高频噪声加 `ignoreErrors`。
- DSN 泄露：在 Sentry 轮换 DSN 并重新部署；旧 DSN 立即禁用。
- 告警风暴：先静音规则、修根因，再恢复阈值；禁止长期关闭支付相关告警。
- source map 泄露风险：只上传到 Sentry，不部署 `.map` 到静态目录。

**记录与归档**：写入 `docs/ops/manual/M12-sentry-YYYYMMDD.md`，包含组织/项目名、DSN 后四位、release 规则、5 个 Cron slug、告警规则截图、演练事件链接、值班接收人。

**对后续开发与上线的影响**：H3 未完成时支付不应上线（回调失败只能靠用户投诉发现），H6 缺少观测证据。Sentry 本身故障不影响业务（接口为 no-op 降级），但会失去定位能力；每次发布必须带 `release`，否则无法按版本回溯。

### 8.5 H4 法务终审 AI 标识文案

**负责角色**：`LEGAL` 主责（终审与书面确认）；`PO` 组织审阅包与跟进；`BE` 提供实现证据、按意见改文案并重跑导出测试。

**前置依赖**：用户协议/隐私政策/内容规范页面已上线；`docs/compliance.md` 为当前版本；可提供 TXT/DOCX 导出样例；章节留痕字段已有真实数据；审核分级与申诉流程草案已就绪（M16）。

**所需材料与凭据**：

| 材料 | 说明 |
| --- | --- |
| 审阅包 | `docs/compliance.md`、`LegalPage.tsx` 页面文案、TXT/DOCX 导出样例、响应头样例 |
| 实现证据 | `ai-label.ts` 的显式文案与机器可读格式、导出文首/文末、DOCX 核心属性、`chapters.ai_label_version` 抽查 |
| 流程文件 | 审核分级（pass/review/block）、拒绝文案、人工复核时限、申诉入口、留痕 180 天策略 |
| 确认方式 | 法务书面确认（邮件或签字 PDF），明确标识版本号 |

**操作步骤**：

1. `PO` 在 `T+0` 提交审阅包，明确需要法务确认的 5 个问题：标识文案、标识位置、版本号规则、留痕期限、申诉与复核流程。
2. `LEGAL` 逐项标注「通过 / 修改 / 不通过」，对拒绝文案与申诉路径给出最终措辞。
3. `BE` 按意见修改；文案与版本号**只改 `apps/api/src/ai-label.ts` 一处**，前端与导出不得硬编码。
4. 若属重大措辞变更：版本号从 `aigc-v1` 升到 `aigc-v2`，同步 `chapters.ai_label_version` 写入、前端展示、DOCX 属性与导出测试快照。
5. 确认留痕策略不少于 180 天，与 `npm run compliance:purge -- --days 180` 的默认值一致。
6. `BE` 重新导出 TXT 与 DOCX 各一份，抽查 20 章 `ai_generated=1` 且版本号一致，页面标识与导出一致。
7. `LEGAL` 书面确认最终版本；`PO` 归档确认件，随后才允许公开上线。

**完成判定**：

- 法务书面确认，且明确标识版本号（`aigc-v1` 或升级后的版本）。
- 书籍详情页、TXT 文首/文末、DOCX 封面/页脚、响应头 `X-AIGC-Label*` 四处文案与版本一致。
- 新生成章节 `ai_generated=1`、`ai_label_version` 为当前版本；抽查 20 章无缺失。
- 审核拒绝文案、人工复核时限、申诉入口与《内容规范》页面一致。
- 审核日志留存参数 ≥ 180 天，清理脚本已接入 cron。

**失败与回退**：

- 法务要求重大改版：暂停公开导出与生成入口（保留只读与已导出文件），改文案并升版本，重跑导出测试与章节抽查后再放开。
- 仅措辞微调：不升版本，记录变更说明与日期，重跑导出快照测试。
- 对「AI 辅助生成」定性有争议：升级到法务负责人与外部合规顾问，未定论前不公开上线。
- 已发布内容需要回溯：按 `ai_label_version` 筛选章节，批量重新导出并替换分发包；数据库无需改动，只重渲染。
- 页面与导出不一致：以 `ai-label.ts` 为唯一事实源，删除前端硬编码后重新发布。

**记录与归档**：写入 `docs/ops/manual/M16-legal-aigc-YYYYMMDD.md`，附法务确认邮件/签字件、版本变更记录（旧版本 → 新版本、变更点、生效日期）、导出样例存放路径。不得把法务个人信息写入仓库。

**对后续开发与上线的影响**：H4 是合规门槛，未通过**不得公开上线**。文案变更可能触发一次前后端发布（版本号变化），需预留 2–5 天；审核与申诉流程会影响客服工单与运营 SOP，需同步培训。

### 8.6 H5 首次真实小额支付联调

**负责角色**：`BE` 主责（下单、回调、履约、对账）；`PO` 负责测试账号与验收；`FIN` 确认金额、退款与对账口径；`OPS` 观察日志与告警。

**前置依赖**：H1、H2、H3 全部完成；测试账号邮箱已验证；准备最低价套餐的小额预算（creator 月付 ¥39）；生产/预发环境回调公网可达；数据库已备份。

**所需材料与凭据**：

| 材料 | 说明 |
| --- | --- |
| 测试账号 | 非管理员、`plan=trial`，邮箱已验证 |
| 扫码设备 | 可完成真实支付的微信账号 |
| 观测入口 | `/api/health`、Sentry、`orders`/`billing_events` 查询、`npm run billing:reconcile` |
| 凭证 | 无新增；复用 H1 的商户配置与 H2 的收据邮箱 |

**操作步骤**：

1. 记录基线：`users.plan='trial'`、`plan_expires_at` 为空、该用户无 `created` 订单；执行一次 `npm run db:backup`。
2. 登录测试账号 → 设置页（或书架）→ 打开升级弹窗 → 选择 creator / 1 个月，确认展示金额为 **¥39**（来自服务端价目表）。
3. 点击立即升级，确认返回订单与二维码；用微信扫码完成真实小额支付。
4. 支付后 5 秒内查询：`orders.status='fulfilled'`、`transaction_id` 非空、`users.plan='creator'`、`plan_expires_at` 约为当前时间 + 1 个月。
5. 验证限额立即生效：新建书上限与每日章节额度按 creator 计算。
6. 检查支付收据邮件：`mail_outbox` 对应记录为 `sent`，邮箱实际收到。
7. 重复回调：优先使用微信商户平台的「重发通知」；若不支持，则在沙箱重放 5 次，确认只履约一次、`plan_expires_at` 不变。
8. 伪造签名与金额篡改：**只在沙箱/本地 mock 环境执行**（真实环境不得篡改真实订单）——伪造 header 应返回 401 且订单不变；金额不一致应拒绝履约。
9. 运行 `npm run billing:reconcile -- --hours 24`，确认输出 0 差异、退出码 0。
10. 如财务允许，发起一笔退款验证人工流程（可选）；退款后不自动降级，按 `docs/billing.md` 记录并人工处理。
11. 保存订单号后四位、交易号后四位、前后方案、到期时间、对账输出与截图。

**完成判定**：

- 真实小额支付成功，5 秒内 `users.plan` 与到期时间正确，限额立即生效。
- 重复回调 5 次只履约一次，到期时间不被重复顺延。
- 伪造签名返回 401 且订单状态不变；金额不一致被拒绝（沙箱证据）。
- `billing:reconcile` 输出 0 差异；收据邮件送达。
- 日志与 Sentry 中检索不到私钥、APIv3 密钥、完整证书或二维码内容。

**失败与回退**：

- 已扣款未升级：等待 5 分钟主动查单补偿；仍失败则按 `fulfillOrder` 服务端流程人工补单并写 `billing_events`，**禁止**直接 `UPDATE users.plan` 跳过审计；保留微信交易号。
- 回调验签失败：检查平台公钥与原始请求体是否被网关改写；期间靠主动查单补偿，修复后重新验证一次。
- 金额不一致：立即关闭支付入口，核对价目表与订单快照；异常订单由 `FIN` 人工退款。
- 收据邮件未送达：不影响履约，按 H2 的回退处理，恢复后补发。
- 重复加时长：立即停止履约任务，核对 `billing_events`，回滚到期时间并登记缺陷。
- 用户投诉退款：按 `docs/billing.md` 人工退款流程处理，保留工单。

**记录与归档**：写入 `docs/ops/manual/M18-payment-first-live-YYYYMMDD.md`，记录订单号后四位、金额、交易号后四位、方案与到期时间前后值、回调次数、对账输出、邮件 outbox id、脱敏截图。二维码内容、密钥、完整证书号不得记录。

**对后续开发与上线的影响**：H5 未通过不得开放购买入口。通过后先灰度：只开放 creator 月付 24 小时，观察支付成功率、对账差异与告警，再开放 studio 与多月套餐。退款与对账需要 `FIN` 持续参与，不能只由开发处理。

### 8.7 H6 支付恢复演练

**负责角色**：`BE` 主责（注入故障、验证恢复）；`OPS` 见证告警与恢复；`FIN` 核对金额与退款；`PO` 签字确认演练通过。

**前置依赖**：H5 通过并产生至少 1 笔真实订单样本；H3 告警可用；`billing:reconcile`、`db:backup` 可执行；选择低峰窗口并提前通知。

**所需材料与凭据**：

| 材料 | 说明 |
| --- | --- |
| 演练清单 | 下方 6 个场景与预期结果 |
| 观测入口 | Sentry、`/api/health`、`orders`/`billing_events`、对账脚本输出 |
| 回滚手段 | 清空 `WECHAT_*` 并重启（下单返回 503，前端显示「暂未开通」）；必要时回滚上一版环境变量与密钥 |
| 数据保护 | 演练前 `npm run db:backup`，记录备份文件名 |

> 当前没有独立的支付功能开关：关闭购买入口以「清空 `WECHAT_*` + 重启」为准，`GET /billing/plans` 会返回 `wechatConfigured=false`。若需要秒级开关，另立开发项，不在本章范围。

**六个演练场景**（每个场景都记录注入方式、预期、实际、恢复时限、证据）：

| 场景 | 注入方式 | 预期结果 | 恢复时限 |
| --- | --- | --- | --- |
| 1 回调丢失 | 阻断/丢弃 `/api/billing/wechat/notify` 请求，正常支付 | 5 分钟内 `billing-orders` 主动查单补偿，订单转 `fulfilled` | ≤10 分钟 |
| 2 重复回调 | 商户平台重发通知 5 次，或沙箱重放 | 只 1 条履约事件，`plan_expires_at` 不变 | 立即 |
| 3 伪造签名 | 篡改 `Wechatpay-Signature/Nonce/Timestamp` | 返回 401，订单与方案不变，Sentry 记录 `wechat_notify_bad_signature` | 立即 |
| 4 金额篡改 | 沙箱构造 `amount.total` 与订单不一致 | 拒绝履约，订单保持 `created`，记录 `amount_mismatch`；已扣款则人工退款 | ≤30 分钟 |
| 5 对账差异 | **仅在预发/备份副本**把一笔已完成订单改为 `created`；生产只做只读比对 | `billing:reconcile` 输出 `[DIFF]`、退出码 1；副本上补单后差异归零 | ≤10 分钟 |
| 6 证书轮换失败 | 预发环境使用旧序列号/错误私钥重启 | 下单失败、回调验签失败并有告警；回滚旧配置后下单恢复 | ≤15 分钟 |

**操作步骤**：

1. 演练前备份数据库，记录开始时间、参与人、环境、当前支付配置版本。
2. 按表格顺序执行场景 1–6；场景 5 的状态修改只在预发/备份副本进行，生产环境仅运行只读对账并核对微信账单；每个场景结束后立即执行一次对账，确认无遗留差异。
3. 每个场景保存证据：Sentry 事件链接、关键日志片段（脱敏）、订单与 `billing_events` 查询结果、`billing:reconcile` 输出。
4. 场景 6 结束后，确认生产支付入口可用（下单返回 `codeUrl`），并再次对账。
5. 汇总问题清单：按「立即修复 / 上线前修复 / 后续迭代」分级，指定责任人与期限。
6. `PO` 与 `FIN` 在演练报告上签字；未通过的场景必须重跑。

**完成判定**：

- 6/6 场景结果符合预期，无重复加时长、无错误降级、无数据错乱。
- 每个场景都有告警或日志证据，且恢复时间满足表中时限。
- 演练结束对账 0 差异，支付入口验证可用。
- 报告已签字，问题清单中「立即修复」项清零。

**失败与回退**：

- 演练产生真实订单：立即停止注入，按 H5 流程处理该订单，必要时由 `FIN` 退款。
- 告警未触发：先修告警再重跑该场景，不得跳过。
- 数据不一致：以 `billing_events` 与微信账单为准人工核对；禁止直接改 `users.plan`。
- 证书回滚失败：恢复上一版环境变量与密钥并重启；仍失败则清空 `WECHAT_*` 关闭支付入口。
- 影响面扩大：立即停止演练、恢复备份、按事故流程通报；择低峰重排。

**记录与归档**：写入 `docs/ops/manual/M18-payment-drill-YYYYMMDD.md`，证据放 `docs/ops/evidence/YYYY-MM/payment-drill-<日期>/`（Sentry 链接、脱敏日志、对账输出、截图）。报告中不得出现密钥、完整证书或二维码内容。

**对后续开发与上线的影响**：H6 未通过则支付保持灰度或关闭入口；通过后才开放全部套餐与正式推广。演练发现的问题进入缺陷清单，修复后必须重跑对应场景；若涉及代码改动，重新走一次 H5 的最小验证。

### 8.8 记录与归档规范

**目录约定**（首次执行时创建，不在仓库中预建空目录）：

```text
docs/ops/
├── manual/                        # 每项人工任务的执行记录（Markdown）
│   ├── M18-wechat-merchant-YYYYMMDD.md
│   ├── M17-smtp-domain-YYYYMMDD.md
│   ├── M12-sentry-YYYYMMDD.md
│   ├── M16-legal-aigc-YYYYMMDD.md
│   ├── M18-payment-first-live-YYYYMMDD.md
│   └── M18-payment-drill-YYYYMMDD.md
└── evidence/
    └── YYYY-MM/                   # 截图、脱敏日志、对账输出、Sentry 链接清单
        ├── wechat-merchant-YYYYMMDD/
        ├── smtp-domain-YYYYMMDD/
        ├── payment-first-live-YYYYMMDD/
        └── payment-drill-YYYYMMDD/
```

**命名规则**：`<M 编号>-<主题>-<YYYYMMDD>.md`；同一天多次执行追加 `-2`、`-3`，不覆盖旧记录。证据目录与记录文件同名，便于互查。

**必填字段**（每条记录开头统一填写）：

| 字段 | 说明 |
| --- | --- |
| 执行时间 | 开始/结束时间（含时区） |
| 执行人 | 角色代码 + 姓名或工号（不写个人敏感信息） |
| 环境 | production / staging / sandbox |
| 外部回执 | 商户审核回执号、SMTP 工单号、Sentry 事件链接、订单号后四位 |
| 结论 | 通过 / 有条件通过 / 不通过 |
| 遗留问题 | 问题描述、等级、责任人、期限、关联缺陷单号 |
| 证据路径 | 对应 `docs/ops/evidence/...` 目录或外部链接 |

**敏感信息约束**：

- 私钥、APIv3 密钥、SMTP 授权码、完整证书、二维码内容只存密码管理器或部署密钥库。
- 文档与截图只允许出现：商户号后四位、证书序列号后四位、DSN 后四位、订单号/交易号后四位。
- 截图必须打码邮箱、手机号、密钥、二维码；日志片段只保留状态码与事件名。
- 违反约束的记录按安全事件处理，立即删除并轮换对应凭据。

**归档与保留**：

- 每项完成后 **24 小时内**补记录；H6 演练报告在 **3 个工作日内**完成签字归档。
- 资质与合同类回执保留至合同终止后 3 年；支付对账与演练记录保留 2 年；法务确认件长期保留。
- 发布前由 `PO` 检查台账：六项状态、证据路径、遗留问题是否清零；未归档视为该项未完成。

**人工任务台账**（与 `docs/manual-tasks.md` 同步维护，完成一项填一行）：

| 编号 | 状态 | 完成日期 | 负责人 | 证据路径 | 遗留问题 |
| --- | --- | --- | --- | --- | --- |
| H1 微信商户资质与证书 | ☐ | — | — | — | — |
| H2 SMTP 域名验证 | ☐ | — | — | — | — |
| H3 Sentry 项目创建 | ☐ | — | — | — | — |
| H4 法务终审 AI 标识 | ☐ | — | — | — | — |
| H5 首笔真实支付联调 | ☐ | — | — | — | — |
| H6 支付恢复演练 | ☐ | — | — | — | — |

### 8.9 对开发与上线的影响汇总

| 编号 | 未完成时的直接后果 | 可用的临时兜底 | 是否阻塞上线 | 对开发的影响 |
| --- | --- | --- | --- | --- |
| H1 | 无法真实收款，`/billing/plans` 返回 `wechatConfigured=false` | 关闭购买入口，后台手动开通 `users.plan` | **阻塞公开收款** | 无代码改动，仅环境变量与证书；换主体需重配 |
| H2 | 找回密码不可用，支付收据无法送达 | 保留 outbox 重试；console 模式仅限内测 | 阻塞「公开上线」与 H5 | 无代码改动；模板与重试已实现 |
| H3 | 支付回调失败只能靠投诉发现，H6 无证据 | DSN 置空为 no-op，业务不受影响 | 阻塞支付上线 | 每次发布需带 release；无业务代码改动 |
| H4 | 合规门槛未通过，AI 标识可能不合规 | 暂停公开导出/生成入口，保留只读 | **阻塞公开上线** | 文案改动可能触发一次前后端发布与版本升级 |
| H5 | 真实支付链路未验证，可能已扣款未升级 | 支付入口保持关闭；已付款订单人工补单/退款 | **阻塞开放购买** | 可能需要修复验签/履约缺陷后重跑 |
| H6 | 故障恢复能力未验证，事故时无处置依据 | 支付保持灰度或关闭入口 | 不阻塞内测，阻塞正式推广 | 发现的问题进入缺陷清单，修复后重跑 |

**发布门槛矩阵**：

| 发布形态 | 必须完成 | 可暂缓 | 说明 |
| --- | --- | --- | --- |
| 受邀内测 | H4（至少首轮意见） | H1、H2、H3、H5、H6 | 关闭支付入口；邮件走 console 并告知用户无法自助找回密码 |
| 公测（不收款） | H4、H2、H3 | H1、H5、H6 | 开放注册与创作，购买入口显示「暂未开通」 |
| 公开收款 | **H1–H6 全部** | 无 | 先灰度 creator 月付 24 小时，再开放全部套餐 |

**灰度与兜底**：

- 灰度顺序：creator 月付 → creator 多月 → studio；每档观察 24 小时。
- 观察指标：支付成功率、回调失败次数、`billing:reconcile` 差异数、`mailBacklog`、5xx 错误率、API p95。
- 任一指标异常：清空 `WECHAT_*` 并重启关闭购买入口（`wechatConfigured=false`），已支付订单继续由查单补偿与人工流程处理。
- 后台手动开通仅作为兜底，必须写 `billing_events` 或工单记录，禁止无记录直接改 `users.plan`。
- 月度复核：`npm run billing:reconcile` 0 差异、`npm run db:metrics` 无告警、演练问题清单无「立即修复」项。

**与里程碑的对应关系**：

| 里程碑 | 依赖的人工任务 | 判定 |
| --- | --- | --- |
| M0 合规门槛 | H4 | 法务书面确认 + 导出/页面标识一致 |
| M1 邮件可用 | H2 | 验证与重置邮件真实送达 |
| M2 可观测上线 | H3 | 500 事件 60 秒内可见且脱敏通过 |
| M3 导出升级 | 无（代码已完成） | DOCX 与 TXT 回归通过 |
| M4 支付上线 | H1、H5、H6 | 小额支付跑通、回调幂等、对账 0 差异、演练通过 |
| M5 Postgres 评估 | 无（持续评估） | 季度评审阈值与 runbook 就绪 |

---

## 九、用户端剩余事项（2026-10-24）

> 原第九章的 P0/P1 与可落地 P2 已完成并归档，相关条目已从本文删除；本章只保留仍需产品决策的事项。
> 代码侧验证：201 例测试 / 28 文件、typecheck 0 error、Web 构建通过；人工外部依赖见第八章 H1–H6。

### 9.1 已完成归档

- 编辑安全：删除书籍入口、章节本地草稿、离开确认、409 冲突兜底。
- 操作闭环：章节删除/重生成、打回与批准、订单历史、通知单条已读与跳转。
- 状态反馈：统一 PageState 三态、导出确认与错误提示、支付轮询与邮箱提示。
- 移动与无障碍：工作台抽屉、顶栏折叠、Modal 焦点管理、全局焦点样式、skip link。
- 合规：注册协议留痕、邮箱验证横幅、AI 标识、内容审核说明、`/app/compliance` 统一入口。
- 原 P2 中除下表 3 项外的条目均已完成；不再在本文保留已解决问题。

### 9.2 待产品决策（3 项）

| 编号 | 事项 | 当前状态 | 需要确认 | 影响 |
| --- | --- | --- | --- | --- |
| P2-15 | 暗色模式与 i18n | 未实现，当前固定 light + 中文 | 是否纳入路线图 | 涉及设计 token 与全量文案，需单独立项 |
| P2-19 | 手机号短信验证码 | 仅格式 + 唯一校验 | 是否接入短信服务 | 涉及服务商、成本、合规与注册转化 |
| P2-21 | 试用到期后 DOCX | 能力可用，文案已对齐 TXT/DOCX | 禁用 DOCX 或继续开放 | 影响免费版导出权益与文案口径 |

### 9.3 后续处理

- 三项决策完成前，不新增相关代码；确认后按普通需求排期。
- 人工外部依赖（微信商户、SMTP、Sentry、法务、首笔支付、恢复演练）仍按第八章 H1–H6 执行。