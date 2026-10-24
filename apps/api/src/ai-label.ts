/**
 * AI 生成内容标识（《人工智能生成合成内容标识办法》口径）。
 * 显式标识给读者看，隐式标识写进文件元数据/响应头，留痕写进数据库与导出事件。
 */
export const AI_LABEL_VERSION = 'aigc-v1';

export interface AiDisclosure {
  version: string;
  model: string;
  generatedAt: string;
  /** 面向读者的显式声明 */
  explicit: string;
  /** 机器可读的隐式标识（响应头 / 文件元数据） */
  machine: string;
}

export function buildAiDisclosure(input: { model?: string; generatedAt?: string } = {}): AiDisclosure {
  const model = input.model?.trim() || 'AI 辅助创作';
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  return {
    version: AI_LABEL_VERSION,
    model,
    generatedAt,
    explicit: `本作品由 AI 辅助生成（模型：${model}），经作者编辑与确认后发布。`,
    machine: `AIGC-LABEL:${AI_LABEL_VERSION}; MODEL:${model}; GENERATED_AT:${generatedAt}`,
  };
}

/** 一本书可能混用模型与人工修订，取实际出现过的模型集合。 */
export function modelSummary(models: Array<string | null | undefined>): string {
  const unique = [...new Set(models.filter((item): item is string => Boolean(item && item.trim())))];
  if (!unique.length) return 'AI 辅助创作';
  return unique.length === 1 ? unique[0] : `${unique[0]} 等`;
}

/** 正文导出文首声明：短、明确、不干扰阅读。 */
export function exportHeader(disclosure: AiDisclosure): string[] {
  return [
    '【AI 生成声明】',
    disclosure.explicit,
    `标识版本：${disclosure.version} · 生成时间：${disclosure.generatedAt}`,
    '',
  ];
}

/** 文件末尾的机器可读块，便于平台或监管工具解析。 */
export function exportFooter(disclosure: AiDisclosure): string[] {
  return ['', '【AI 生成信息（机器可读）】', disclosure.machine, ''];
}
