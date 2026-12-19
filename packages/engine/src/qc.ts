import {
  AI_BANNED_WORDS,
  AI_WORD_LIMIT,
  FORBIDDEN_IMAGES,
  WORD_COUNT_MAX,
  WORD_COUNT_MIN,
} from './constants';
import type { QcDetail, QcReport } from './types';

/** 去空白后的有效字数，与旧流水线 `text.replace(/\s/g,'').length` 完全一致。 */
export function countWords(text: string): number {
  return text.replace(/\s/g, '').length;
}

/**
 * 收集真实词频与最多 limit 条去重上下文片段。
 * 注意：旧实现把每个词的计数上限截断为 limit(3)，导致"单个词滥用 20 次"反而不触发
 * AI 词门槛（3 > 3 不成立）。产品版改为统计真实出现次数，属于有意修复的漏判。
 */
function collect(text: string, word: string, limit = 3): { count: number; samples: string[] } {
  let index = 0;
  let count = 0;
  const samples: string[] = [];
  while (true) {
    const pos = text.indexOf(word, index);
    if (pos === -1) break;
    count += 1;
    if (samples.length < limit) {
      const from = Math.max(0, pos - 18);
      const to = Math.min(text.length, pos + word.length + 18);
      const fragment = text.slice(from, to).replace(/\n/g, ' ');
      if (!samples.includes(fragment)) samples.push(fragment);
    }
    index = pos + word.length;
  }
  return { count, samples };
}

/** 引号外第一人称计数：支持中英文引号与「」。 */
export function countOutsideQuotes(text: string): number {
  let depth = 0;
  let outside = 0;
  for (const ch of text) {
    if (ch === '“' || ch === '「') depth += 1;
    else if (ch === '”' || ch === '」') depth = Math.max(0, depth - 1);
    else if (ch === '我' && depth === 0) outside += 1;
  }
  return outside;
}

/**
 * 硬质量门。规则与线上一致：
 * 字数 1800-2800；AI 套话合计 >3；禁意象 >0；引号外"我" >0 —— 任一命中即 hard。
 */
export interface QcOptions {
  /** 画像为第一人称叙事时允许引号外“我”，不把其判为硬伤 */
  allowFirstPerson?: boolean;
  /** 题材允许的 AI 套话上限；默认沿用硬门 3 */
  aiWordLimit?: number;
  /** 题材禁意象；默认沿用全局 FORBIDDEN_IMAGES */
  forbiddenImages?: readonly string[];
}

export function runQc(text: string, options: QcOptions = {}): QcReport {
  const details: QcDetail[] = [];
  const forbiddenImages = options.forbiddenImages ?? FORBIDDEN_IMAGES;
  const aiWordLimit = options.aiWordLimit ?? AI_WORD_LIMIT;

  for (const word of AI_BANNED_WORDS) {
    const { count, samples } = collect(text, word);
    if (count > 0) details.push({ type: 'AI词', word, count, samples });
  }
  for (const word of forbiddenImages) {
    const { count, samples } = collect(text, word);
    if (count > 0) details.push({ type: '禁意象', word, count, samples });
  }

  const outside = countOutsideQuotes(text);
  if (outside > 0 && !options.allowFirstPerson) {
    details.push({ type: '引号外我', word: '我', count: outside, samples: [] });
  }

  const aiCount = details.filter((d) => d.type === 'AI词').reduce((sum, d) => sum + d.count, 0);
  const imageCount = details.filter((d) => d.type === '禁意象').reduce((sum, d) => sum + d.count, 0);
  const wordCount = countWords(text);

  const issues: string[] = [];
  if (wordCount < WORD_COUNT_MIN) issues.push(`字数不足 ${wordCount}`);
  if (wordCount > WORD_COUNT_MAX) issues.push(`字数超限 ${wordCount}`);
  if (aiCount > aiWordLimit) issues.push(`AI词超标 ${aiCount}/上限${aiWordLimit}`);
  if (imageCount > 0) issues.push(`禁意象 ${imageCount}`);
  if (outside > 0 && !options.allowFirstPerson) issues.push(`引号外我 ${outside}`);

  return {
    wordCount,
    issues,
    hard: issues.length > 0,
    details,
    aiCount,
    imageCount,
    outsideQuoteCount: outside,
    allowFirstPerson: Boolean(options.allowFirstPerson),
  };
}

/** 把 QC 明细翻译成可直接拼进重写提示词的"逐词清零"指令。 */
export function buildQcBlock(report: QcReport): string {
  const lines: string[] = [];
  for (const detail of report.details) {
    const loc = detail.samples.length ? `（示例：${detail.samples.join('｜')}）` : '';
    if (detail.type === '禁意象') {
      lines.push(`【禁意象清零】"${detail.word}"出现${detail.count}处${loc}：删除该意象，整句改写为具体动作/环境/声音等实在描写（禁止同义氛围词替换），改后必须 0 处。`);
    } else if (detail.type === 'AI词') {
      lines.push(`【AI套话清零】"${detail.word}"出现${detail.count}处${loc}：改写为具体动作/心理/物件细节，改后全章合计 ≤${AI_WORD_LIMIT}。`);
    } else {
      lines.push(`【引号外我清零】引号外"我"出现${detail.count}处：改为第三人称转述，或给直接引语加引号，改后必须 0 处。`);
    }
  }
  if (report.wordCount > WORD_COUNT_MAX) {
    lines.push(`【字数压缩】当前 ${report.wordCount} 字超出上限，压缩到目标区间：删减枝节与重复描写，保留剧情骨架、关键对话与结尾落点。`);
  }
  if (report.wordCount < WORD_COUNT_MIN) {
    lines.push(`【字数补足】当前 ${report.wordCount} 字低于下限：补充冲突细节、人物反应与感官描写，不得注水复述。`);
  }
  return lines.join('\n');
}
