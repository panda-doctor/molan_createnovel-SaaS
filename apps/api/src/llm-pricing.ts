/**
 * LLM 价格表（P1-A 成本透明）。
 *
 * 三条约束：
 *   1. **估算口径**：价格按厂商公开价目表折算人民币元/百万 token，页面必须标注"估算，以厂商账单为准"；
 *   2. **不伪造**：未知模型返回 null，只展示 token，不展示费用；
 *   3. **可追溯**：价格表带版本号，落库的 cost_micros 是"按当时的版本估算"，改价不回溯历史。
 *
 * 单位：`cost_micros` 是微元（1 元 = 1,000,000 微元）。
 * 因为价格是"元 / 百万 token"，所以 `cost_micros = tokens × 价格`，无需再除以 1e6。
 */

export const PRICING_VERSION = 1;

export const PRICING_NOTE = '费用为估算值，最终以厂商账单为准';

export interface LlmPrice {
  /** 元 / 百万 prompt token */
  promptPerMillion: number;
  /** 元 / 百万 completion token */
  completionPerMillion: number;
}

interface PricingRule extends LlmPrice {
  provider: string;
  /** 模型名精确匹配或作为前缀匹配（大小写不敏感），用于覆盖带版本后缀的模型 */
  model: string;
}

/**
 * 2026-11 公开价目表估算值（元/百万 token）。
 * 厂商调价时：新增一个版本条目并升 `PRICING_VERSION`，不要直接改历史价格。
 */
const RULES: readonly PricingRule[] = Object.freeze([
  { provider: 'deepseek', model: 'deepseek-chat', promptPerMillion: 2, completionPerMillion: 8 },
  { provider: 'deepseek', model: 'deepseek-reasoner', promptPerMillion: 4, completionPerMillion: 16 },

  { provider: 'siliconflow', model: 'Qwen/Qwen2.5-72B-Instruct', promptPerMillion: 4.13, completionPerMillion: 4.13 },
  { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V3', promptPerMillion: 2, completionPerMillion: 8 },

  { provider: 'moonshot', model: 'moonshot-v1-8k', promptPerMillion: 12, completionPerMillion: 12 },
  { provider: 'moonshot', model: 'moonshot-v1-32k', promptPerMillion: 24, completionPerMillion: 24 },
  { provider: 'moonshot', model: 'moonshot-v1-128k', promptPerMillion: 60, completionPerMillion: 60 },

  { provider: 'zhipu', model: 'glm-4-flash', promptPerMillion: 0, completionPerMillion: 0 },
  { provider: 'zhipu', model: 'glm-4-plus', promptPerMillion: 50, completionPerMillion: 50 },

  { provider: 'dashscope', model: 'qwen-plus', promptPerMillion: 0.8, completionPerMillion: 2 },
  { provider: 'dashscope', model: 'qwen-max', promptPerMillion: 2.4, completionPerMillion: 9.6 },
]);

/** 找不到精确/前缀价格时返回 null（未知模型只展示 token）。 */
export function priceFor(providerId: string, model: string): LlmPrice | null {
  const provider = (providerId ?? '').toLowerCase();
  const name = (model ?? '').toLowerCase();
  if (!provider || !name || provider === 'mock' || name === 'mock') return null;

  const rule = RULES.find(
    (item) => item.provider === provider && name.startsWith(item.model.toLowerCase()),
  );
  if (!rule) return null;
  return { promptPerMillion: rule.promptPerMillion, completionPerMillion: rule.completionPerMillion };
}

/**
 * 估算费用（微元）。未知模型返回 `priced: false` 且 `costMicros: null`。
 */
export function costMicrosFor(
  providerId: string,
  model: string,
  promptTokens: number,
  completionTokens: number,
): { costMicros: number | null; priced: boolean; pricingVersion: number } {
  const price = priceFor(providerId, model);
  if (!price) return { costMicros: null, priced: false, pricingVersion: PRICING_VERSION };
  const prompt = Math.max(0, Math.round(promptTokens));
  const completion = Math.max(0, Math.round(completionTokens));
  return {
    costMicros: Math.round(prompt * price.promptPerMillion + completion * price.completionPerMillion),
    priced: true,
    pricingVersion: PRICING_VERSION,
  };
}

/**
 * 字符 → token 的兜底估算（厂商未返回 usage 时使用）。
 * 中文为主的网文场景按 1 字 ≈ 0.6 token 估；英文/代码会偏保守，所以结果标记 `usage_estimated`。
 */
export function estimateTokens(chars: number): number {
  return Math.max(0, Math.ceil(chars * 0.6));
}
