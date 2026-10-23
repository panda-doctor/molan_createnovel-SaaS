/**
 * 正文可读性指标。口径沿用 run_build/analyze_prose.py:45-119，
 * 并补充"开篇钩子/章末钩子"两项启发式判断（仅用于看板，不参与 QC 硬门）。
 */

/** 统计口径词表（比审稿黑名单更宽，用于度量"AI 味浓度"）。 */
export const METRIC_AI_WORDS = [
  '像', '仿佛', '宛如', '犹如', '如同', '恰似', '似乎', '好像', '几乎', '微微',
  '缓缓', '轻轻', '隐隐', '渐渐', '瞬间', '一抹', '一丝', '一缕', '眸', '眼帘',
  '嘴角', '心中', '暗道', '低语', '呢喃', '不由', '下意识', '不由自主', '某种', '般', '似的',
] as const;

const CONFLICT_MARKERS = [
  '“', '「', '突然', '猛地', '却', '竟然', '没想到', '喊', '冲', '抢', '砸', '摔',
  '血', '疼', '疼', '裂', '碎', '报警', '监控', '退学', '欠', '骗', '威胁', '质问', '滚',
];

const SUSPENSE_MARKERS = ['却', '竟', '这时', '忽然', '突然', '不对', '为什么', '谁', '？', '…', '“'];

export interface ProseMetrics {
  wordCount: number;
  paragraphCount: number;
  sentenceCount: number;
  avgSentenceLength: number;
  avgParagraphLength: number;
  dialogueRatio: number;
  aiHits: number;
  aiHitsPerThousand: number;
  openingHook: boolean;
  endingHook: boolean;
  innerMonologueHits: number;
  appearanceHits: number;
}

const clean = (text: string) => text.replace(/\s+/g, '');

export function analyzeProse(text: string): ProseMetrics {
  const compact = clean(text);
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter((p) => clean(p).length >= 10);
  const sentences = compact.split(/[。！？!?…]+/).filter((s) => s.length >= 2);
  const lines = text.split('\n').filter((line) => line.trim().length > 0);
  const dialogueLines = lines.filter((line) => /[“”「」]/.test(line)).length;

  const aiHits = METRIC_AI_WORDS.reduce((sum, word) => sum + compact.split(word).length - 1, 0);

  const opening = compact.slice(0, 120);
  const ending = compact.slice(-120);
  const trimmedEnd = compact.slice(-1);

  const innerHits = (compact.match(/心想|暗道|嘀咕|盘算|琢磨|寻思|念头|咯噔|暗骂|心说|心里|暗自/g) ?? []).length;
  const appearanceHits = (text.split('\n').filter((p) => /(穿着|留着|一双|一头|个子|长得|皮肤|面容|眉眼|胡子|发际|衣袖|眼镜|清瘦|圆脸|方脸)/.test(p))).length;

  return {
    wordCount: compact.length,
    paragraphCount: paragraphs.length,
    sentenceCount: sentences.length,
    avgSentenceLength: sentences.length ? round1(sentences.reduce((s, x) => s + x.length, 0) / sentences.length) : 0,
    avgParagraphLength: paragraphs.length ? round1(paragraphs.reduce((s, x) => s + clean(x).length, 0) / paragraphs.length) : 0,
    dialogueRatio: lines.length ? round1((dialogueLines / lines.length) * 100) : 0,
    aiHits,
    aiHitsPerThousand: compact.length ? round1((aiHits / compact.length) * 1000) : 0,
    openingHook: CONFLICT_MARKERS.some((marker) => opening.includes(marker)),
    endingHook:
      ['？', '?', '…', '”', '"'].includes(trimmedEnd) ||
      SUSPENSE_MARKERS.some((marker) => ending.includes(marker)),
    innerMonologueHits: innerHits,
    appearanceHits,
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 批量聚合，供质量看板使用。 */
export function aggregateMetrics(items: ProseMetrics[]): {
  chapters: number;
  avgWordCount: number;
  avgSentenceLength: number;
  avgParagraphLength: number;
  avgDialogueRatio: number;
  aiHitsPerChapter: number;
  openingHookRate: number;
  endingHookRate: number;
} {
  const n = items.length || 1;
  return {
    chapters: items.length,
    avgWordCount: Math.round(items.reduce((s, x) => s + x.wordCount, 0) / n),
    avgSentenceLength: round1(items.reduce((s, x) => s + x.avgSentenceLength, 0) / n),
    avgParagraphLength: round1(items.reduce((s, x) => s + x.avgParagraphLength, 0) / n),
    avgDialogueRatio: round1(items.reduce((s, x) => s + x.dialogueRatio, 0) / n),
    aiHitsPerChapter: round1(items.reduce((s, x) => s + x.aiHits, 0) / n),
    openingHookRate: round1((items.filter((x) => x.openingHook).length / n) * 100),
    endingHookRate: round1((items.filter((x) => x.endingHook).length / n) * 100),
  };
}
