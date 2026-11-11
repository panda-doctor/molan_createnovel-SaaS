import { describe, expect, it } from 'vitest';
import { costMicrosFor, estimateTokens, PRICING_VERSION, priceFor } from './llm-pricing';

/** P1-A：价格表口径与单位（微元 = tokens × 元/百万 token）。 */
describe('LLM 价格表', () => {
  it('已知模型按前缀匹配，返回双向价格', () => {
    expect(priceFor('deepseek', 'deepseek-chat')).toEqual({ promptPerMillion: 2, completionPerMillion: 8 });
    // 带日期后缀的模型也应命中
    expect(priceFor('deepseek', 'deepseek-chat-2026-01')).toEqual({ promptPerMillion: 2, completionPerMillion: 8 });
    expect(priceFor('dashscope', 'qwen-plus')).toEqual({ promptPerMillion: 0.8, completionPerMillion: 2 });
  });

  it('未知模型 / mock 返回 null（只给 token，不给费用）', () => {
    expect(priceFor('deepseek', 'some-new-model')).toBeNull();
    expect(priceFor('unknown-provider', 'deepseek-chat')).toBeNull();
    expect(priceFor('mock', 'mock')).toBeNull();
  });

  it('费用换算：百万 token × 单价 = 微元', () => {
    const cost = costMicrosFor('deepseek', 'deepseek-chat', 1_000_000, 1_000_000);
    expect(cost).toMatchObject({ costMicros: 10_000_000, priced: true, pricingVersion: PRICING_VERSION });
  });

  it('零价模型 priced=true 但费用为 0（区分"免费"与"未知"）', () => {
    expect(costMicrosFor('zhipu', 'glm-4-flash', 5000, 3000)).toMatchObject({ costMicros: 0, priced: true });
  });

  it('未知模型 costMicros=null 且 priced=false', () => {
    expect(costMicrosFor('deepseek', 'mystery', 1000, 100)).toMatchObject({ costMicros: null, priced: false });
  });

  it('字符估算按 0.6 token/字，负数归零', () => {
    expect(estimateTokens(1000)).toBe(600);
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(-10)).toBe(0);
  });
});
