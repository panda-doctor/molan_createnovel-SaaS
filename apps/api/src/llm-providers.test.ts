import { describe, expect, it } from 'vitest';
import {
  chatCompletionsUrl, findLlmProvider, listLlmProviders, llmProviderOrDefault, maskedKey,
  publicLlmProviders, resolveLlmModel,
} from './llm-providers';

describe('LLM 厂商目录', () => {
  it('只包含国内厂商，不含 OpenAI/OpenRouter', () => {
    const ids = listLlmProviders().map((provider) => provider.id);
    expect(ids).toEqual(['deepseek', 'siliconflow', 'moonshot', 'zhipu', 'dashscope']);
    expect(ids).not.toContain('openai');
    expect(ids).not.toContain('openrouter');
  });

  it('公开目录不暴露内部 baseUrl，只暴露官方地址', () => {
    const providers = publicLlmProviders();
    expect(providers[0]).toMatchObject({
      id: 'deepseek',
      label: 'DeepSeek',
      address: 'https://api.deepseek.com',
    });
    expect(providers[0]).not.toHaveProperty('baseUrl');
    expect(providers[0]).not.toHaveProperty('publicAddress');
  });

  it('未知厂商回退 DeepSeek，模型空值回退厂商默认模型', () => {
    expect(llmProviderOrDefault('removed-vendor').id).toBe('deepseek');
    expect(findLlmProvider('openai')).toBeUndefined();
    const zhipu = findLlmProvider('zhipu');
    expect(zhipu).toBeTruthy();
    expect(resolveLlmModel(zhipu!, null)).toBe('glm-4-flash');
    expect(resolveLlmModel(zhipu!, 'glm-4-plus')).toBe('glm-4-plus');
  });

  it('拼接 chat completions 地址不会重复斜杠', () => {
    const provider = findLlmProvider('siliconflow');
    expect(provider).toBeTruthy();
    expect(chatCompletionsUrl(provider!)).toBe('https://api.siliconflow.cn/v1/chat/completions');
    expect(chatCompletionsUrl({ ...provider!, baseUrl: 'https://proxy.example/v1/' }))
      .toBe('https://proxy.example/v1/chat/completions');
  });

  it('掩码只使用厂商前缀与后四位', () => {
    expect(maskedKey(findLlmProvider('deepseek')!, 'abcd')).toBe('sk-••••••••abcd');
    expect(maskedKey(findLlmProvider('zhipu')!, 'wxyz')).toBe('••••••••wxyz');
  });
});