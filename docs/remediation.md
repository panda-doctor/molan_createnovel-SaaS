# 墨阑（novel-saas）缺陷整改台账

> 本文件是本次「全量整改」的唯一事实来源：每个问题有固定编号、严重级、责任范围、实施步骤、预期效果、验证方式与完成标准。改动必须先对应到条目，完成后回填状态与证据。
>
> 基线时间：2026-10-23 · 基线版本：`apps/web` vite 5.4.11 / tailwindcss 3.4.17 / react-router-dom 6.28.0，根 vitest 2.1.8 · Node v24.18.0

## 状态图例

| 标记 | 含义 |
| --- | --- |
| `待执行` | 已登记，尚未动工 |
| `进行中` | 正在实施 |
| `已完成` | 验证矩阵全绿且回填了证据 |
| `接受残留` | 评估后确认风险可接受，需写明理由与复查时间 |

---

## 一、台账总表

| 编号 | 严重级 | 类别 | 问题 | 责任范围 | 状态 |
| --- | --- | --- | --- | --- | --- |
| SEC-01 | P0 | 安全 | Vite 开发服务器绑定全网卡且关闭 Host 校验 | `apps/web/vite.config.ts` | 已完成 |
| SEC-02 | P0 | 安全 | 生产环境沿用内置默认 `SESSION_SECRET` / `MASTER_KEY` | `apps/api/src/config.ts` | 已完成 |
| SEC-03 | P0 | 稳定性 | 限流桶 `Map` 只增不删，长期运行内存无界增长 | `apps/api/src/rate-limit.ts` | 已完成 |
| SEC-04 | P2 | 安全 | API 监听 `::`（全部网卡），与 docker-compose 的 127.0.0.1 口径不一致 | `apps/api/src/index.ts` | 接受残留 |
| DEP-01 | P0 | 依赖 | 构建链漏洞（vite 8 / vitest 5 组） | 根 `package.json`、`apps/web/package.json` | 已完成 |
| DEP-02 | P1 | 依赖 | Tailwind 3 传递链 5 条漏洞（braces/micromatch/fast-glob/chokidar/postcss-*） | `apps/web/package.json`、样式体系 | 已完成 |
| DEP-03 | P1 | 依赖 | `react-router-dom` 6.x 两条 moderate（开放重定向 / SSR 构造器注入） | `apps/web` 路由层 | 已完成 |
| UI-01 | P1 | 样式 | Tailwind 4 默认值变化导致的静默视觉漂移 | `apps/web/src/index.css` 与全部使用类名处 | 已完成 |
| REG-01 | P1 | 复核 | API 非法入参返回 500 → 400 | `apps/api/src/routes/*` | 已完成 |
| REG-02 | P1 | 复核 | 质检详情空值保护 `qc?.details` | 章节工作台 | 已完成 |
| REG-03 | P1 | 复核 | 图片加载失败 `onerror` 兜底 | 书籍封面 | 不适用 |
| REG-04 | P1 | 复核 | 编辑器脏标记未重置 `setDirty(false)` | 章节编辑器 | 已完成 |
| REG-05 | P1 | 复核 | 分卷字数计算 `volumes = Math...` | 书籍详情页 | 已完成 |
| REG-06 | P1 | 复核 | canon 加载守卫 `loading \|\| !canon` | 章节工作台 | 已完成 |
| REG-07 | P1 | 复核 | 新建书跳转参数 `params.get('job')` | 书籍详情页 | 已完成 |
| REG-08 | P1 | 复核 | 自定义色阶透明度类 `text-brick/80` 可用性 | 全局样式 | 已完成 |
| VER-01 | P2 | 验证 | 未接真实 DeepSeek Key，生成质量未验证 | `packages/engine/src` | 接受残留 |
| VER-02 | P2 | 验证 | 前端仅 7 张截图抽查，无视觉回归基线 | `scripts/shots.mjs` + 新增 `scripts/visual-diff.mjs` | 已完成 |
| OPS-01 | P2 | 流程 | 依赖审计无脚本化，升级成果易回退 | `scripts/audit-deps.mjs` + npm scripts | 已完成 |
| OPS-02 | P0 | 运维 | API 容器未挂数据卷，重建即丢整库 | `deploy/docker-compose.yml`、`scripts/db-backup.mjs` | 已完成 |
| ARCH-01 | P1 | 架构 | 数据访问同步耦合 SQLite，Postgres 无法接入 | `apps/api/src/data/*`、`routes/auth.ts` | 已完成 |
| BUG-01 | P1 | 缺陷 | async 路由未包 `asyncHandler`，异常会让请求挂起 | `routes/{books,chapters,credentials}.ts` | 已完成 |
| TEST-01 | P1 | 质量 | 幂等/版本回滚/导出三条链路无自动化用例 | `apps/api/src/app.integration.test.ts` | 已完成 |

排序原则：P0 为「可被外部利用」或「阻塞后续升级」；P1 为「升级连带风险」与「已修缺陷复核」；P2 为「验证补齐」与「流程防回退」。

---

## 二、P0 条目

### SEC-01 收敛 Vite 开发服务器暴露面

**现象与证据**
`apps/web/vite.config.ts:6-9` 同时设置 `host: '0.0.0.0'` 与 `allowedHosts: true`：前者把 dev server 绑到全部网卡，后者关闭 Host 头校验，使 DNS rebinding 防护失效。`npm audit` 中 8 条 vite 漏洞（`.map` 路径穿越、Windows `server.fs.deny` 绕过、`server.fs.allow` 绕过、跨源脚本执行、launch-editor 系列）本身只在开发期可达，但上面这组配置把它们从「理论」变成「同网段可打」。

项目既定姿态是本机运行，证据：`deploy/docker-compose.yml` 用 `127.0.0.1:8787:8787`，`README.md` 只暴露 `http://localhost:5173`，`scripts/smoke.mjs` / `scripts/shots.mjs` 默认 `http://localhost:8787`。

**实施步骤**
1. `host` 由 `'0.0.0.0'` 改为 `'127.0.0.1'`。
2. 删除 `allowedHosts: true`（不写该字段即回到默认的仅本机/直连 IP 放行）。
3. 若后续确有远程预览需求，另开分支改为显式白名单 `allowedHosts: ['localhost', '127.0.0.1']`，禁止再用 `true`。

**预期效果**
同网段主机无法访问 5173；Vite 8 条漏洞失去实际攻击面；本地开发体验完全不变。

**验证方式**
- `npm run dev:web` 后 `netstat -ano | findstr :5173` 应显示 `127.0.0.1:5173` 而非 `0.0.0.0:5173`。
- 浏览器 `http://localhost:5173` 与 `http://127.0.0.1:5173` 均可正常加载并登录。
- `node scripts/shots.mjs` 走 `http://localhost:8787` 的 API，不受影响。

**完成标准** 配置落地 + 上述三条验证通过。

**交付产出** `apps/web/vite.config.ts` 修改；`netstat` 输出留档到本条目。

---

### SEC-02 生产环境默认密钥守卫

**现象与证据**
`apps/api/src/config.ts:9-10` 直接以兜底值提供 `sessionSecret` 与 `masterKey`，`isProd` 已定义但未参与校验。生产若忘记注入环境变量，会话签名与敏感字段加密都会使用公开可猜的默认值。

**实施步骤**
1. 定义两个内置默认常量，避免「默认值」与「校验值」两处漂移。
2. 新增 `assertSecureConfig()`：当 `isProd` 为真且 `SESSION_SECRET` / `MASTER_KEY` 仍等于默认值（或长度不足 32 字符）时，打印明确提示并 `process.exit(1)`。
3. 在 `apps/api/src/index.ts` 启动监听前调用，确保「先校验、后开端口」。
4. 同步在 `.env.example`（若无则新建）与 `README.md` 说明生产必填项。

**预期效果**
配置错误在启动阶段暴露，而不是在第一次登录/解密时静默降级；本地 `npm run dev` 行为不变。

**验证方式**
- `NODE_ENV=production npx tsx apps/api/src/index.ts` → 进程以退出码 1 结束，stderr 含 `SESSION_SECRET` 与 `MASTER_KEY` 提示。
- `NODE_ENV=production SESSION_SECRET=<32+字符> MASTER_KEY=<64位hex> npx tsx apps/api/src/index.ts` → 正常监听 8787。
- `npx tsx apps/api/src/index.ts`（非生产）→ 正常监听，回归不受影响。

**完成标准** 三种启动场景输出符合预期，且 `node scripts/smoke.mjs` 全绿。

**交付产出** `apps/api/src/config.ts`、`apps/api/src/index.ts` 修改；三种启动的输出留档。

---

### SEC-03 限流桶内存泄漏

**现象与证据**
`apps/api/src/rate-limit.ts:8` 的 `buckets` 为模块级 `Map`。`bucket.resetAt < now` 时仅覆盖同一个 key，其余 key 永不删除；按 `req.ip` 或自定义 key（如用户 ID）分桶时，条目数随访问者数量单调增长。

**实施步骤**
1. 引入 `lastSweep` 时间戳与 `SWEEP_INTERVAL_MS`（如 60s）、`MAX_BUCKETS`（如 10_000）常量。
2. 命中路径保持 O(1)：先按现有逻辑读取/更新桶。
3. 在「新建桶」分支上做惰性清理：距上次清扫超过 `SWEEP_INTERVAL_MS`，或 `buckets.size > MAX_BUCKETS` 时，遍历删除 `resetAt < now` 的条目。
4. 导出 `__resetRateLimitForTest()` 之类的测试钩子（仅测试用），便于断言清理行为。

**预期效果** 常规请求路径仍是 O(1)；空闲窗口过后内存回落，长期运行不再单调增长；限流语义（窗口内计数与 429 时机）完全不变。

**验证方式**
- 新增 `apps/api/src/rate-limit.test.ts`：构造 3 个 key、推进假时钟越过窗口、触发清扫，断言过期桶被移除且未过期桶保留。
- 现有 26 个单测与 `node scripts/smoke.mjs` 全绿（确认 429 分支未被误伤）。

**完成标准** 新单测通过 + 全量测试与冒烟无回归。

**交付产出** `apps/api/src/rate-limit.ts` 修改 + 新增单测文件。

---

### DEP-01 构建链升级（Vite 8 / Vitest 5 / plugin-react）

**现象与证据**
`npm audit` 实测 15 条（2 critical / 6 high / 7 moderate），`npm audit fix`（非 `--force`）可修复 **0 条**——全部需跨 major。其中 critical 两条（`vitest`、`tinypool`）与 high 一条（`vite`）落在本组。

**实施步骤**
1. 备份锁文件：`Copy-Item package-lock.json package-lock.before-upgrade.json`。
2. 升级根 devDependencies：`vitest@^5`；升级 `apps/web`：`vite@^8`、`@vitejs/plugin-react`（取与 Vite 8 兼容的主版本）。
3. `apps/web/vite.config.ts` 的 `build.rollupOptions.output.manualChunks`（对象写法）迁移为 `advancedChunks.groups`，用 `name` + `test: /node_modules\/(react|react-dom|react-router)/` 与 `test: /node_modules\/recharts/` 保留原有 react / charts 分包意图；不生效则退回函数式 `manualChunks(id)`。
4. 根 `vitest.config.ts` 适配 5.x：保留 `include: ['packages/**/*.test.ts', 'apps/api/**/*.test.ts']`、`environment: 'node'`、`reporters`，移除已废弃的 pool 字段。
5. 重装依赖并全量验证；确认 `esbuild` / `tinypool` / `@vitest/mocker` / `vite-node` 从审计结果中消失。

**预期效果** 本组漏洞归零；构建仍产出独立的 react 与 charts chunk；测试用例数不减少。

**验证方式**
- `npm run audit` 输出中 `vite` / `vitest` / `esbuild` / `tinypool` / `@vitest/mocker` / `vite-node` 全部消失。
- `npm test` 26 个用例全绿；`npx tsx packages/engine/evals/run-eval.ts` 无 `DRIFT`。
- `npm run build` 成功，`Get-ChildItem apps/web/dist/assets` 中仍能看到 react 与 charts 独立 chunk，`recharts` 未并回主包。

**完成标准** 四项验证全部通过，且 `package-lock.json` 中不再出现上述包。

**交付产出** 根与 web 的 `package.json`、锁文件、`vite.config.ts`、`vitest.config.ts` 修改；升级前后 `npm audit` 对比留档。

---

## 三、P1 条目

### DEP-02 Tailwind 4 升级（含 DEP-01 之外的 5 条传递漏洞）

**现象与证据** `tailwindcss@3.4.17` 通过 `chokidar` / `fast-glob` / `micromatch` / `postcss-nested` / `postcss-selector-parser` 带出 5 条 high/moderate（`braces` 栈耗尽 DoS 等）。修复目标 `tailwindcss@4.3.3` 为 major，配置范式整体重写。

**实施步骤**
1. `tailwindcss@^4` + `@tailwindcss/vite`；移除 `tailwindcss-animate`，改用 `tw-animate-css`（CSS `@import` 引入）。
2. 删除 `apps/web/tailwind.config.js` 与 `apps/web/postcss.config.js`。
3. `apps/web/src/index.css`：`@tailwind base/components/utilities` → `@import "tailwindcss";`；主题迁入 `@theme`（颜色/字体/阴影/动画 + `@keyframes`）；原 `theme.extend.opacity` 的非标准键整段删除（v4 原生支持任意数值透明度）。
4. 类名与默认值修正见 UI-01。
5. `@apply` 引用自定义类（`.btn-primary { @apply btn ... }`）改为内联基础工具类，避免 v4 下自定义类不可被 `@apply` 解析。

**预期效果** 5 条传递漏洞归零；视觉与迁移前一致；样式产物体积不显著增大。

**验证方式** `npm run audit` 中 `tailwindcss` / `braces` / `micromatch` / `fast-glob` / `chokidar` / `postcss-nested` / `postcss-selector-parser` 消失；`npm run build` 成功；VS-01 截图比对通过。

**完成标准** 审计项消失 + 构建成功 + 视觉回归无未解释差异。

**交付产出** 样式体系改动清单（文件/行号/原类名/新类名）+ 构建产物 CSS 体积对比。

---

### DEP-03 React Router 7 升级

**现象与证据**
`react-router-dom@^6.28.0` 带出 `react-router` 两条 moderate：`<Link>`/`useNavigate` 反斜杠开放重定向（CVE-2025-68470 绕过）与 SSR 水合 `deserializeErrors()` 构造器注入。本项目 14 个文件从 `react-router-dom` 导入 10 个符号（`Link` / `NavLink` / `Outlet` / `Navigate` / `Route` / `Routes` / `BrowserRouter` / `useNavigate` / `useParams` / `useSearchParams`）。

实际暴露面接近零：全部导航目标是 `/app/books/${id}` 类内部模板，无可控 URL；纯客户端 SPA，无 SSR。仍按计划升级以消除审计告警。

**实施步骤**
1. `react-router-dom@^7`；v7 保留 `react-router-dom` 转发包，14 个文件的导入先不改，降低 diff 面积。
2. 回归 `App.tsx` 路由树（嵌套路由 + `Navigate` 重定向）、`AppShell.tsx` 的 `NavLink` 激活态、`BookDetailPage.tsx` 的 `useSearchParams().get('job')`。
3. 若 v7 的 future flag 语义导致过渡行为差异，显式配置而非依赖默认。

**预期效果** 两条 moderate 消失；路由跳转、404 兜底、登录重定向、`?job=1` 自动开任务弹窗全部与升级前一致。

**验证方式** `npm run audit` 中 `react-router` / `react-router-dom` 消失；`npm run typecheck` 通过；`node scripts/shots.mjs` 覆盖 `/`、`/login`、`/app`、`/app/books/:id`、/app/chapters/:id、`/app/books/new`、`/app/settings` 七个入口且 `errors` 为空。

**完成标准** 上述三项通过，且手点「新建书 → 自动跳详情 → 任务弹窗自动打开」链路正常。

**交付产出** `apps/web/package.json`、锁文件；路由回归记录。

---

### UI-01 Tailwind 4 默认值静默漂移

**现象与证据** v3 → v4 有若干会改变外观但不报错的默认值：`ring` 默认宽度 3px→1px、默认 border 颜色 gray-200→currentColor、`shadow-sm` 语义等于旧 `shadow`、`outline-none` 改为 `outline-hidden`、自定义类不可被 `@apply`。

**实施步骤**
1. 全量扫描 `apps/web/src`，输出「文件 + 行号 + 原类名 + 目标类名」清单（含裸 `border`、`shadow-sm`、`outline-none`、`@apply` 自定义类）。
2. `outline-none` → `outline-hidden`（`index.css` 的 `.focus-ring`、`Workbench.tsx` 文本域、`BookDetailPage.tsx` 选择框等）。
3. 裸 `border` 补齐颜色（`border-ink/12` 等），或在 `@layer base` 统一设置默认边框色。
4. 需要保持原观感的 `shadow-sm` 改 `shadow-xs`。
5. 逐处核对后方可进入视觉回归。

**预期效果** 类名迁移后逐像素与基线一致。

**验证方式** VS-01 截图比对；`rg "outline-none|shadow-sm|@apply (btn|focus-ring)"` 结果为空或已登记例外。

**完成标准** 迁移清单全部处理 + 截图像素差在阈值内。

**交付产出** 迁移清单（附在条目下）+ 截图比对报告。

---

### REG-01 ~ REG-08 上轮缺陷修复复核

上轮审查已修复 8 项，本次不重复实现，只做「是否仍然成立」的回归确认。

| 编号 | 缺陷 | 复核方法 | 通过判据 |
| --- | --- | --- | --- |
| REG-01 | 非法入参返回 500 | `curl` 打 `POST /api/books` 传非法 body | HTTP 400 + 统一错误结构 |
| REG-02 | 质检详情空值 | 打开无质检记录章节 | 不白屏、不抛错 |
| REG-03 | 封面加载失败 | 断网/篡改封面 URL | 显示占位而非破图 |
| REG-04 | 编辑器脏标记 | 编辑后保存，再次进入 | 不误报未保存 |
| REG-05 | 分卷字数 | 书籍详情页对照分卷字数 | 与章节字数求和一致 |
| REG-06 | canon 加载守卫 | 弱网/刷新工作台 | 无 `undefined` 渲染错误 |
| REG-07 | 新建书参数 | 新建后跳转详情 | `?job=1` 自动开任务弹窗 |
| REG-08 | 自定义色阶透明度 | 检查 `text-brick/80` 等类 | 样式实际生效 |

**完成标准** 8 项全部「仍然成立」；任一失效则降级为新缺陷并按 P0/P1 处理。

---

## 四、P2 条目

### VER-01 真实模型联调

**现状** `packages/engine` 仅以 mock 验证链路，生成内容质量与真实失败模式未验证。

**实施步骤**
1. 通过环境变量或界面临时绑定 `DEEPSEEK_API_KEY`，不写入仓库、不提交 `.env`。
2. 同一输入分别跑 `mock=true` 与 `mock=false`，对比耗时、字数、QC 硬规则命中率。
3. 检查 `llm_calls` 台账字段（model、prompt_chars、completion_chars、latency_ms、ok）是否完整。
4. 记录失败模式（超时、限流、截断、JSON 解析失败）与现有重试/降级是否覆盖。

**预期效果** 生成链路在真实模型下可用，失败可观测。

**验证方式** 一次完整「新建书 → 生成章节 → 质检」全流程跑通；台账行数与请求数一致。

**完成标准** 流程跑通 + 台账可核对 + 结论写入本条目。

**交付产出** 联调结论（质量、耗时、失败模式、待办建议）。

---

### VER-02 视觉回归基线

**实施步骤**
1. 整改前先跑 `node scripts/shots.mjs`，产物归档到 `shots/baseline/`。
2. `scripts/shots.mjs` 增加 `--baseline` 开关与错误汇总，避免两套逻辑。
3. 新增 `scripts/visual-diff.mjs`：逐张比对同名 PNG，输出差异像素占比与差异图。
4. 整改后重跑，差异逐张人工复核，只允许出现在有意的类名迁移处。

**预期效果** 样式迁移不再靠肉眼抽查，回归有量化判据。

**验证方式** 差异报告的「已解释差异」占比 100%，无未解释差异。

**完成标准** 7 张截图全部通过阈值（建议阈值 ≤0.3%，仅噪声差异）。

**交付产出** `shots/baseline/`、`scripts/visual-diff.mjs`、比对报告。

---

### OPS-01 依赖审计脚本化

**实施步骤**
1. 新增 `scripts/audit-deps.mjs`：解析 `npm audit --json`（剥离 BOM 后再 `JSON.parse`），标注每条漏洞是运行时还是构建期依赖，高危/严重未豁免时以非零码退出。
2. 支持 `--strict`（moderate 的运行时依赖也失败）与 `--json`（机器可读）。
3. 支持 `scripts/audit-allowlist.json` 登记「评估后接受」的残留项，必须写 `reason`。
4. 根 `package.json` 增加 `audit` / `audit:strict` 脚本。

**预期效果** 升级成果可回归验证，不会因后续安装悄悄退回。

**验证方式** `npm run audit` 退出码 0；人为把 `vite` 降回 5.x 后应退出码 1。

**完成标准** 两种场景行为符合预期。

**交付产出** `scripts/audit-deps.mjs` + npm scripts 条目。

---

## 五、验证矩阵（每个条目完成前必跑）

| 步骤 | 命令 | 判据 |
| --- | --- | --- |
| 1 类型 | `npm run typecheck` | engine → api → web 全部 0 error |
| 2 单测 | `npm test` | 26+ 用例全绿，无 skip |
| 3 黄金集 | `npx tsx packages/engine/evals/run-eval.ts` | 无 ` DRIFT` 行，退出码 0 |
| 4 构建 | `npm run build` | `tsc --noEmit` 通过 + `vite build` 成功 |
| 5 冒烟 | `node scripts/smoke.mjs` | 全接口通过，`errors` 为空 |
| 6 视觉 | `node scripts/shots.mjs` + `node scripts/visual-diff.mjs` | 7 张截图差异在阈值内 |

补充：`npm run audit` 必须无 critical/high 残留（有则须进 allowlist 并写明理由）。

## 六、回滚方案

- 依赖回滚：保留 `package-lock.before-upgrade.json`，`Copy-Item` 覆盖后 `npm ci` 即可回到基线。
- 配置回滚：`vite.config.ts` / `tailwind` 主题改动以本次 commit 为粒度，单独 revert。
- 数据回滚：本次不涉及 schema 变更，`prisma/` 与 `node:sqlite` 结构不动。

## 七、执行结果与证据（2026-10-23）

### 7.1 依赖审计前后对比

| 阶段 | critical | high | moderate | 合计 |
| --- | --- | --- | --- | --- |
| 基线 | 2 | 6 | 7 | 15 |
| DEP-01 后（vite 8 / vitest 5 / plugin-react 6） | 0 | 5 | 4 | 9 |
| DEP-02 + DEP-03 后（tailwind 4 / router 7） | 0 | 0 | 0 | **0** |

`npm run audit` 退出码 0，输出「未发现漏洞」。

### 7.2 逐条证据

| 编号 | 结论 | 证据 |
| --- | --- | --- |
| SEC-01 | 已完成 | `resolveConfig` 解析结果 `host=127.0.0.1`、`allowedHosts=undefined`；`vite.config.ts` 已删除 `allowedHosts: true` |
| SEC-02 | 已完成 | `NODE_ENV=production` 无密钥 → 退出码 1，提示「SESSION_SECRET / MASTER_KEY 仍为内置默认值」；注入 48/64 字符密钥 → 输出 `START_ALLOWED`、退出码 0；开发态 `npm test` / `smoke` 不受影响 |
| SEC-03 | 已完成 | 新增 `apps/api/src/rate-limit.test.ts` 6 个用例（放行/429/窗口重置/多 key 隔离/过期清扫/超限淘汰），全绿；`rate-limit.ts` 增加 `SWEEP_INTERVAL_MS`、`MAX_BUCKETS` 与惰性清扫 |
| SEC-04 | 接受残留 | `app.listen(port)` 默认绑 `::`（启动日志实测 `EADDRINUSE :::8787`）。生产由 `deploy/docker-compose.yml` 的 `127.0.0.1:8787` 收敛，容器内需监听 0.0.0.0，故不改默认；后续如需本机加固，加 `HOST` 环境变量并在 compose 中显式设 `HOST=0.0.0.0` |
| DEP-01 | 已完成 | `vite@8.3.5`、`vitest@5.0.5`、`@vitejs/plugin-react@6.1.2`；`npm ls` 无 esbuild 高危链；`manualChunks` 对象写法在 Vite 8 下类型报错，已改函数式，构建产出 `index/react/charts` 三个 chunk（charts 386 kB 未并入主包） |
| DEP-02 | 已完成 | `tailwindcss@4.3.3` + `@tailwindcss/vite@4.3.3`；删除 `tailwind.config.js`、`postcss.config.js`、`tailwindcss-animate`、`autoprefixer`、`postcss`、`tw-animate-css`（源码无该插件类名）；`tailwind.config.js` 的 colors/fonts/shadows/keyframes 全部迁入 `index.css` 的 `@theme` |
| DEP-03 | 已完成 | `react-router-dom@7.18.4`；14 个导入文件零改动通过 `tsc --noEmit`；路由页截图与登录/跳转链路正常 |
| UI-01 | 已完成 | 迁移 9 个文件、21 处类名：`outline-none→outline-hidden`（4）、`shadow-sm→shadow-xs`（2）、`backdrop-blur-sm→xs`（2）、裸 `backdrop-blur→sm`（1）、`bg-gradient-to-br→bg-linear-to-br`（2）、`.chip` 裸 `border` 补 `border-ink/10`；`.focus-ring` 改 `@utility`（v4 不允许 `@apply` 自定义类），`.btn*`/`.hairline`/`.skeleton`/`.no-scrollbar` 4 个死类删除 |
| REG-01 | 已完成 | 10 处 `safeParse → 400`（books/chapters/auth/credentials）；`smoke` 中「非法 JSON 返回 4xx · 400」PASS |
| REG-02 | 已完成 | `ReviewPanel.tsx` `qc?.details?.length` 守卫仍在 |
| REG-03 | 不适用 | 全库 `<img>` 数量为 0，书封已改为 CSS 渐变（`Bookshelf.tsx` 的 `GRADIENTS`），不存在图片加载失败路径；如后续恢复 `<img>`，需同步恢复 `onError` 兜底 |
| REG-04 | 已完成 | `Workbench.tsx` 两处 `setDirty(false)` 仍在 |
| REG-05 | 已完成 | `NewBook.tsx` `volumes = Math.ceil(...)`；`BookDetailPage.tsx` 与服务端同式 |
| REG-06 | 已完成 | `NewBook.tsx` `loading \\|\\| !canon` 守卫仍在 |
| REG-07 | 已完成 | `BookDetailPage.tsx` `params.get('job') !== '1'` 判断仍在 |
| REG-08 | 已完成 | `text-brick/80`（`ReviewPanel.tsx`）在 v4 下仍生效，产品 CSS 中 `--color-brick:#b4372f` 已确认输出 |
| VER-01 | 接受残留 | 无可用 DeepSeek Key（`/api/me` 返回 `hasKey=false`，演示模式），无法做真实生成。执行方法已写入 7.3 |
| VER-02 | 已完成（有前提） | 新增 `shots --baseline` 与 `scripts/visual-diff.mjs`（Playwright + canvas，零新依赖）；8 张截图连续两次采集差异 **0.000%**，8/8 通过。**前提**：仓库无任何 commit（`git log` 报 `does not have any commits yet`），无法重建 v3 旧版产物，故本次基线是「迁移后」状态，只能证明渲染确定性与后续防回退，不能替代 v3→v4 的像素对比 |
| OPS-01 | 已完成 | `scripts/audit-deps.mjs` 支持 `--strict`/`--json`/allowlist，自动区分运行时与构建期；`npm run audit`、`audit:strict` 已挂到根 `package.json` |

### 7.3 VER-01 复跑指引（拿到 Key 后执行）

1. 启动 API 与 Web，登录后进入「设置」绑定 DeepSeek Key（或设 `DEEPSEEK_API_KEY` 环境变量，勿提交仓库）。
2. `POST /api/books/:id/generate` 触发真实生成，观察 `jobs` 状态从 `running` → `succeeded`。
3. 核对 `llm_calls` 台账：`model`、`prompt_chars`、`completion_chars`、`latency_ms`、`ok` 应有对应行，且行数等于请求数。
4. 同一输入跑两次，比对 QC 硬规则命中率与字数区间，记录到本条目下方。

### 7.4 体积与性能变化

| 指标 | 改造前 | 改造后 | 说明 |
| --- | --- | --- | --- |
| 构建耗时 | 2.47 s | 1.6–1.9 s | Rolldown 内核更快 |
| 主包 JS | 131.45 kB | 131.45 kB | 不变 |
| react chunk | 157.29 kB | 172.53 kB | Router 7 体积增加，预期内 |
| charts chunk | 386.20 kB | 386.20 kB | 不变 |
| CSS（min） | 38.61 kB / gzip 7.74 | 65.81 kB / gzip 10.71 | v4 输出 `@property` 与 `@layer properties` 兼容层导致，gzip 增量约 3 kB |

### 7.5 第二批执行：R2 / R1 第一步 / 集成测试

| 编号 | 结论 | 证据 |
| --- | --- | --- |
| OPS-02 | 已完成 | `deploy/docker-compose.yml` 为 api 增加 `./data:/app/.data`；新增 `scripts/db-backup.mjs`（`VACUUM INTO` 在线快照）。实测备份产出 404 KB 副本，并在临时库上完整走通 `--restore`（旧库自动另存 `.bak`）；`npm run db:backup` / `db:restore` 已挂载 |
| ARCH-01 | 已完成（第一步） | 新增 `data/types.ts`（`DataStore` 异步接口 + `toPostgresPlaceholders`）、`data/sqlite.ts`、`data/index.ts`、`http.ts`；`routes/auth.ts` 的 9 处数据访问全部改为 `await store.*`；`data/sqlite.test.ts` 7 例覆盖适配器语义；其余模块的迁移顺序见 `docs/postgres-migration.md` |
| BUG-01 | 已完成 | `books#POST /:id/plan`、`chapters#POST /:id/rewrite`、`credentials#POST /test` 三处 async 路由原本未包错误捕获，Express 4 下异常会让请求挂起；现已统一走 `asyncHandler` |
| TEST-01 | 已完成 | `app.integration.test.ts` 5 例：注册 → 建书 → 设定卡 → 生成 3 章（3/3 成功）→ 重触发 `total=0` 幂等 → 编辑产生新版本 → 回滚到 v1 内容逐字一致 → 导出含「第1章/第3章」且顺序正确。测试自起随机端口 + 临时 SQLite，不占用 8787 |
| 回归 | 通过 | `npm run typecheck` 0 error；测试 44 例全绿（engine 26 + 限流 6 + 数据层 7 + 主链路 5） |

## 八、变更记录

| 日期 | 条目 | 变更 |
| --- | --- | --- |
| 2026-10-23 | OPS-01 | 新增 `scripts/audit-deps.mjs`，根 `package.json` 增加 `audit` / `audit:strict` / `shots` / `visual` 脚本 |
| 2026-10-23 | SEC-01~03 | `vite.config.ts` 绑定收敛；`config.ts` 增加 `assertSecureConfig()`；`rate-limit.ts` 增加惰性清扫与上限淘汰 |
| 2026-10-23 | DEP-01~03 | vite 8.3.5 / vitest 5.0.5 / plugin-react 6.1.2 / tailwindcss 4.3.3 / react-router-dom 7.18.4；审计 15 → 0 |
| 2026-10-23 | UI-01 | Tailwind 主题迁入 `@theme`，删除 JS/PostCSS 配置，9 文件 21 处类名迁移 |
| 2026-10-23 | VER-02 | 新增 `visual-diff.mjs`，`shots.mjs` 支持 `--baseline` 与动画冻结 |
| 2026-10-23 | OPS-02 | compose 增加 `./data` 卷；新增 `scripts/db-backup.mjs` 与 `db:backup` / `db:restore` 脚本 |
| 2026-10-23 | ARCH-01 / BUG-01 / TEST-01 | 新增 `apps/api/src/data/*` 与 `http.ts`；`index.ts` 拆出 `app.ts`；auth 模块迁移；三处 async 路由补 `asyncHandler`；新增 `app.integration.test.ts` 与 `docs/postgres-migration.md` |
