# 国内 LLM 厂商接入（P0-A）

> **状态**：2026-11-05 已实现。厂商地址由服务端预置，用户只选择厂商/模型；不接受用户提交 Base URL。

## 1. 已接入厂商

| id | 厂商 | 接入地址 | 默认模型 | 建议模型 |
|---|---|---|---|---|
| `deepseek` | DeepSeek | `https://api.deepseek.com` | `deepseek-chat` | `deepseek-chat`、`deepseek-reasoner` |
| `siliconflow` | 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-72B-Instruct` | `Qwen/Qwen2.5-72B-Instruct`、`deepseek-ai/DeepSeek-V3` |
| `moonshot` | 月之暗面 | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` | `moonshot-v1-8k`、`moonshot-v1-32k` |
| `zhipu` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` | `glm-4-flash`、`glm-4-plus` |
| `dashscope` | 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | `qwen-plus`、`qwen-max` |

**未接入**：OpenAI、OpenRouter 及其他境外厂商（按产品要求只保留国内厂商）。

所有厂商走 Chat Completions 兼容协议 `POST {baseUrl}/chat/completions`，使用 Bearer Key。

## 2. 配置

- `DEEPSEEK_BASE_URL`：仅覆盖 DeepSeek 的实际请求地址（可指向自建代理）；前端仍展示官方地址。
- `DEEPSEEK_MODEL`：仅覆盖 DeepSeek 的默认模型。
- 其他厂商地址/默认模型在 `apps/api/src/llm-providers.ts` 中维护。

## 3. 数据库

`api_keys`：

```sql
provider TEXT NOT NULL DEFAULT 'deepseek'
model    TEXT
```

- 旧行 `provider` 自动为 `deepseek`，`model` 为空时使用厂商默认模型。
- 一个账号只保留一套当前 Key；切换厂商必须填写新 Key。
- 同厂商只改模型可以不重填 Key。

## 4. API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/credentials/providers` | 返回国内厂商目录（不含 Key/Cipher/内网地址） |
| POST | `/api/credentials/models` | body `{ provider?, key? }`；用临时 Key 或已保存 Key 拉取厂商 `/models`，返回模型列表与推荐模型 |
| PUT | `/api/credentials` | body `{ key?, provider?, model? }`；带 Key 保存/切换，不带 Key 仅改同厂商模型 |
| POST | `/api/credentials/test` | 按已保存厂商/模型测试连接 |
| GET | `/api/auth/me` | 返回 `keyProvider/keyProviderLabel/keyModel/keyMasked` |

错误码：

- `unknown_provider`：厂商不在目录。
- `key_required`：无 Key 时尝试保存。
- `key_required_for_provider`：切换厂商未填新 Key。
- `invalid_key`：Key 为空/含空白/长度不合法。
- `no_key`：测试连接时未绑定。
- `no_models`：厂商 `/models` 返回空列表。
- `upstream_error` / `unreachable`：厂商返回错误或网络不可达。

## 5. 生成链路

- `api-key.ts#llmTargetFor(userId)` 解析厂商与模型。
- `llm.ts#callLlm` 使用目标厂商地址和模型，并把真实模型写入 `llm_calls.model`。
- 章节落库 `chapters.ai_model` 使用实际模型；mock 时为 `demo`。
- 厂商错误会归类为 `llm_auth` / `llm_rate_limit` / `llm_timeout` / `llm_upstream` 等。

## 6. 设置页交互

- 用户填入 Key 后失焦（或点“获取模型”）会请求 `/api/credentials/models`。
- **未填写该厂商 Key 且没有已保存 Key 时，模型控件保持空、禁用，不显示默认模型/建议模型/占位提示。**
- 模型列表来自厂商 `/models`；页面自动选择推荐模型：
  1. 已保存的模型（若仍在列表中）；
  2. 厂商默认模型；
  3. 厂商建议模型；
  4. 列表第一项。
- 获取失败时回退为手动输入模型名，不阻塞保存。
- 临时 Key 只用于本次模型列表请求，不落库。

## 7. 新增厂商

1. 在 `apps/api/src/llm-providers.ts` 的 `BUILTIN_PROVIDERS` 增加一个对象。
2. 在 `credentials.integration.test.ts` 增加厂商目录断言（如需要）。
3. 确保地址为 HTTPS、支持 Chat Completions 兼容协议。
4. 不需要数据库迁移。

## 8. 安全边界

- 用户不能提交任意 Base URL，避免 SSRF。
- Key 仍 AES-256-GCM 加密；接口/日志/审计只出现 `last4`。
- 测试连接限流 6 次/分钟。
- Key 长度 8–300、不含空白；不再强制 `sk-` 前缀（兼容智谱）。
- 模型名只做长度/字符集校验，允许厂商新增模型而无需改代码。

## 9. 验证

已通过：

- `llm-providers.test.ts`：目录、回退、地址拼接、掩码。
- `credentials.integration.test.ts`：保存/切换/模型-only/测试连接/上游错误/撤销。
- `llm.integration.test.ts`：`callLlm` 使用所选厂商与模型，`llm_calls.model` 正确。
- 后端全量 63 文件 / 475 用例通过；Web `tsc` + `vite build` 通过。
- **真实 API 验证**：2026-11-06 用户侧使用真实 Key 验证通过（厂商/模型发现与测试连接）。自动化测试仍使用 mock 上游，避免 CI 依赖外部网络与真实 Key。

## 10. 输出预算、截断与取消（2026-11-17）

- **预算**：集中在 `apps/api/src/llm-budgets.ts`；实际请求 `max_tokens = min(调用点预算, provider.maxOutputTokens, LLM_MAX_OUTPUT_TOKENS)`。
- **错误语义**：`finish_reason=length` 且内容为空 → `llm_budget`；有内容 → `llm_truncated`；`content_filter` → `llm_blocked`；401/403 → `llm_auth`（不重试）。
- **重试**：预算/截断放大 1.5 倍重试一次；厂商拒绝更大的 `max_tokens` 时回落原预算；空输出只重试一次；5xx/超时/限流最多 3 次。
- **可观测**：`llm_calls` 记录 `finish_reason`、`error_code`、`attempts`、`reasoning_chars`，能区分“预算不足”和“模型异常”。
- **思考模式**：DeepSeek `deepseek-flash` / `v4-pro` 默认开启思考且 effort=high；生成时默认发送 `thinking:{type:"disabled"}`（`LLM_THINKING=off`）。实测出现过思考 18,720 字符、正文 0 字符的 `llm_budget`；`deepseek-chat` / `deepseek-reasoner` 不发该参数，代理不支持时 400 自动去掉参数重试。
- **卷蓝图**：真实模型必须覆盖本卷全部章号；失败返回 `blueprint_failed/blueprint_incomplete`，**不写占位任务**；设置页/书籍页可点「重新生成蓝图」。
- **取消**：书籍页或工作台「停止生成」会调用 `POST /api/jobs/:id/cancel`，中断在飞请求并释放未用额度；已完成章节保留。