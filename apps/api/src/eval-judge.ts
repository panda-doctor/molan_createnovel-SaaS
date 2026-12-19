/**
 * AI 盲评裁判（V1.1）：只看到匿名 X/Y 两份样本与评分标准，不知道哪份是基线/画像。
 * AI 评分只作辅助，不能替代人工盲评；正式结论仍以人工盲评与真实模型数据为准。
 */
export interface BlindJudgeResult {
  winner: 'X' | 'Y' | 'tie';
  confidence: number;
  scores: {
    X: { styleConsistency: number; genreFit: number; naturalness: number; engagement: number };
    Y: { styleConsistency: number; genreFit: number; naturalness: number; engagement: number };
  };
  rationale: string;
}

export function buildBlindPairJudgePrompt(args: {
  target: string;
  caseFocus: string;
  rubric: Record<string, number>;
  optionX: string;
  optionY: string;
}): string {
  const rubricText = Object.entries(args.rubric).map(([key, weight]) => `${key}（权重 ${weight}）`).join('；');
  return [
    `你是盲评裁判。下面有同一测试任务的两份匿名输出 X 和 Y，请只根据文本质量判断，不要猜测版本。`,
    `【测试目标】${args.target}｜【案例焦点】${args.caseFocus}`,
    `【评分维度】${rubricText}`,
    '维度均按 0–100 打分，重点比较：题材匹配、风格一致性、语言自然度、叙事吸引力；若差异不足以判断则判 tie，不要强行分胜负。',
    `【匿名输出 X】\n${args.optionX.slice(0, 5000)}`,
    `【匿名输出 Y】\n${args.optionY.slice(0, 5000)}`,
    '严格只输出 JSON：{"winner":"X|Y|tie","confidence":0-100,"scores":{"X":{"styleConsistency":0-100,"genreFit":0-100,"naturalness":0-100,"engagement":0-100},"Y":{"styleConsistency":0-100,"genreFit":0-100,"naturalness":0-100,"engagement":0-100}},"rationale":"不超过 200 字的具体依据"}。',
  ].join('\n\n');
}

function clampScore(value: unknown, fallback = 60): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function parseBlindJudge(raw: string): BlindJudgeResult | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const scores = (obj.scores ?? {}) as Record<string, Record<string, unknown>>;
    const side = (value: Record<string, unknown> | undefined) => ({
      styleConsistency: clampScore(value?.styleConsistency),
      genreFit: clampScore(value?.genreFit),
      naturalness: clampScore(value?.naturalness),
      engagement: clampScore(value?.engagement),
    });
    const winner = obj.winner === 'X' || obj.winner === 'Y' ? obj.winner : 'tie';
    return {
      winner,
      confidence: clampScore(obj.confidence, 50),
      scores: { X: side(scores.X), Y: side(scores.Y) },
      rationale: typeof obj.rationale === 'string' ? obj.rationale.slice(0, 200) : '',
    };
  } catch {
    return null;
  }
}
