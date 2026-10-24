# 内容安全与 AI 标识

> 适用范围：用户输入（题材、设定卡、正文改稿、局部重写指令）与模型输出（设定卡、章节、重写结果）。
> 目标：全链路可审核、可追溯、可申诉；审核故障不阻塞创作主流程。
> 代码：`apps/api/src/moderation.ts`、`moderation/`、`ai-label.ts`。

---

## 1. 审核分级

| 决策 | 含义 | 处置 |
| --- | --- | --- |
| `pass` | 未命中风险 | 正常落库/返回 |
| `review` | 低危或审核降级 | 内容落库并标记待复核，记录 `moderation_logs`，不打断作者 |
| `block` | 高危 | 用户输入返回 422 `content_rejected`；模型输出让任务失败并写 `error_code='moderation_blocked'`，章节不落库 |

判定规则：

- 关键词兜底始终先执行，高危命中直接阻断，省掉外部调用。
- 配置 `MODERATION_PROVIDER=aliyun` 时叠加阿里云内容安全，取两者更严格的结果。
- 外部审核超时（默认 1500ms）或报错时降级为关键词结果，`degraded=1`，任务继续。
- `MODERATION_PROVIDER=off` 仅用于本地调试，生产禁止。

## 2. 接入点

| 场景 | 位置 | 说明 |
| --- | --- | --- |
| `book_input` | 建书、`PATCH /books/:id`、设定卡编辑 | 题材与核心设定入库前 |
| `canon_output` | 设定卡任务写库前 | 模型产出的设定卡 |
| `chapter_output` | `produceChapter()` 写章节前、手工保存 | 正文与改稿 |
| `rewrite_output` | 局部重写返回前 | 选中文本的重写结果 |

任务失败码 `moderation_blocked` 会透传到任务详情，前端给出「内容未通过审核，请修改后重试」。
用户输入被拒时返回：

```json
{ "error": "content_rejected", "message": "内容未通过审核（分类），请修改后重试" }
```

## 3. 留痕与隐私

`moderation_logs` 字段：

| 字段 | 说明 |
| --- | --- |
| `user_id` / `scene` | 谁、在哪个环节 |
| `provider` / `decision` / `categories` | 谁判的、结论、分类 |
| `text_hash` | 文本 SHA-256 前 32 位，**不存原文** |
| `latency_ms` / `degraded` | 耗时与是否降级 |
| `created_at` | 时间 |

约束：

- 不记录正文、prompt、模型原始响应。
- 日志与 Sentry 事件同样不允许出现正文（见 `docs/observability.md`）。
- 留存不少于 6 个月；清理命令：

```bash
npm run compliance:purge -- --days 180          # 干跑，只统计
npm run compliance:purge -- --days 180 --apply  # 实际删除
```

保留天数低于 180 会被脚本拒绝。

## 4. AI 生成标识（aigc-v1）

三类标识必须同时存在：

| 类型 | 位置 | 内容 |
| --- | --- | --- |
| 显式标识 | TXT 文首、DOCX 封面与页脚、书籍详情页 | `本作品由 AI 辅助生成（模型：xxx），经作者编辑与确认后发布。` |
| 隐式标识 | TXT 文末机器块、DOCX 核心/自定义属性、响应头 | `AIGC-LABEL:aigc-v1; MODEL:xxx; GENERATED_AT:...` |
| 生成留痕 | `chapters.ai_generated` / `ai_label_version` / `ai_model`、`generation_logs` | 哪一章、用哪个模型、标识版本 |

导出响应头：`X-AIGC-Label`、`X-AIGC-Model`、`X-AIGC-Label-Version`。

版本化：文案与版本号集中在 `ai-label.ts`，法务调整文案时只改一处，不散落在路由与导出代码里。

## 5. 人工复核与申诉

1. `review` 内容进入日志，运营按工单抽查；确认违规后下架章节并通知作者。
2. 作者对 `block` 有异议时，可通过工单提交复核，运营在 2 个工作日内答复。
3. 复核需要在 `billing_events` 之外的独立记录中留痕（当前记入工单系统，后续再做管理台）。
4. 误杀率过高时先调关键词分级阈值，再考虑切换供应商；不得直接关闭审核。

## 6. 自检清单

- [ ] 含违规词的 `topic` 建书返回 422，数据库无新书行
- [ ] mock 模型输出命中违规分类时任务失败、章节不落库
- [ ] 审核超时 1.5 秒时任务仍成功，日志有 `moderation_degraded`
- [ ] TXT/DOCX 导出 100% 含显式声明与响应头
- [ ] 抽查 20 章 `ai_generated=1` 且 `ai_label_version='aigc-v1'`
- [ ] `moderation_logs` 与日志中检索不到正文原文与 prompt
- [ ] 审核日志保留 ≥ 180 天，清理脚本已接入 cron
