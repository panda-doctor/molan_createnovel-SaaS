/**
 * 预置 LLM 厂商目录。
 *
 * 安全边界：厂商地址由服务端维护，前端只能选择 id，不能提交 Base URL，
 * 避免把本服务变成任意地址的 HTTP 代理（SSRF）。
 *
 * 只收录国内厂商；新增厂商 = 在此增加一个对象，无需数据库迁移。
 */
import { config } from './config';

export interface LlmProvider {
  id: string;
  label: string;
  /** 实际请求地址；DeepSeek 允许用 DEEPSEEK_BASE_URL 覆盖（可能为内网代理） */
  baseUrl: string;
  /** 对用户展示的官方地址，不暴露内网代理 */
  publicAddress: string;
  docsUrl: string;
  keyPrefix: string;
  keyPlaceholder: string;
  defaultModel: string;
  suggestedModels: string[];
  /** 单次响应可接受的最大输出 token；用于预算夹取，防止把厂商拒单当成模型故障 */
  maxOutputTokens: number;
}

const BUILTIN_PROVIDERS: readonly LlmProvider[] = Object.freeze([
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: config.deepseekBaseUrl,
    publicAddress: 'https://api.deepseek.com',
    docsUrl: 'https://platform.deepseek.com/api_keys',
    keyPrefix: 'sk-',
    keyPlaceholder: 'sk-...',
    defaultModel: config.llmModel,
    suggestedModels: unique([config.llmModel, 'deepseek-reasoner']),
    maxOutputTokens: 16384,
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    publicAddress: 'https://api.siliconflow.cn/v1',
    docsUrl: 'https://cloud.siliconflow.cn/account/ak',
    keyPrefix: 'sk-',
    keyPlaceholder: 'sk-...',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    suggestedModels: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
    maxOutputTokens: 16384,
  },
  {
    id: 'moonshot',
    label: '月之暗面',
    baseUrl: 'https://api.moonshot.cn/v1',
    publicAddress: 'https://api.moonshot.cn/v1',
    docsUrl: 'https://platform.moonshot.cn/console/api-keys',
    keyPrefix: 'sk-',
    keyPlaceholder: 'sk-...',
    defaultModel: 'moonshot-v1-8k',
    suggestedModels: ['moonshot-v1-8k', 'moonshot-v1-32k'],
    maxOutputTokens: 8192,
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    publicAddress: 'https://open.bigmodel.cn/api/paas/v4',
    docsUrl: 'https://bigmodel.cn/usercenter/apikeys',
    keyPrefix: '',
    keyPlaceholder: 'API Key',
    defaultModel: 'glm-4-flash',
    suggestedModels: ['glm-4-flash', 'glm-4-plus'],
    maxOutputTokens: 8192,
  },
  {
    id: 'dashscope',
    label: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    publicAddress: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    docsUrl: 'https://bailian.console.aliyun.com/',
    keyPrefix: 'sk-',
    keyPlaceholder: 'sk-...',
    defaultModel: 'qwen-plus',
    suggestedModels: ['qwen-plus', 'qwen-max'],
    maxOutputTokens: 8192,
  },
]);

export const DEFAULT_LLM_PROVIDER_ID = 'deepseek';

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

export function listLlmProviders(): readonly LlmProvider[] {
  return BUILTIN_PROVIDERS;
}

/** 对前端公开的字段：不返回实际 baseUrl（可能被覆盖为内网地址）。 */
export function publicLlmProviders(): Array<Omit<LlmProvider, 'baseUrl' | 'publicAddress'> & { address: string }> {
  return BUILTIN_PROVIDERS.map(({ baseUrl: _baseUrl, publicAddress, ...rest }) => ({
    ...rest,
    address: publicAddress,
  }));
}

export function findLlmProvider(id: string): LlmProvider | undefined {
  return BUILTIN_PROVIDERS.find((provider) => provider.id === id);
}

/** 未知/空 id 回退默认厂商；用于旧数据与已下线厂商的兜底。 */
export function llmProviderOrDefault(id: string | null | undefined): LlmProvider {
  return (id ? findLlmProvider(id) : undefined) ?? BUILTIN_PROVIDERS[0];
}

export function resolveLlmModel(provider: LlmProvider, model: string | null | undefined): string {
  const trimmed = model?.trim();
  return trimmed || provider.defaultModel;
}

/**
 * DeepSeek Flash / V4 Pro 默认开启思考模式，且支持 thinking:{type:'disabled'}。
 * deepseek-chat、deepseek-reasoner 不发该参数：前者无思考，后者强制思考。
 */
export function supportsThinkingToggle(providerId: string, model: string): boolean {
  if (providerId !== 'deepseek') return false;
  if (/reasoner/i.test(model)) return false;
  return /flash|v4-pro/i.test(model);
}

export function shouldDisableThinking(
  providerId: string, model: string, mode: 'on' | 'off',
): boolean {
  return mode === 'off' && supportsThinkingToggle(providerId, model);
}

export function chatCompletionsUrl(provider: LlmProvider): string {
  return `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
}

/** OpenAI-compatible 模型列表端点；部分厂商可能不支持，需由调用方降级。 */
export function modelsUrl(provider: LlmProvider): string {
  return `${provider.baseUrl.replace(/\/+$/, '')}/models`;
}

/** Key 掩码只依赖 last4 与厂商前缀，不接触明文。 */
export function maskedKey(provider: LlmProvider, last4: string): string {
  return `${provider.keyPrefix}••••••••${last4}`;
}