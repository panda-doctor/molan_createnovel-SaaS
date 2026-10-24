/**
 * 关键词兜底：外部审核不可用或超时时的最后一道防线。
 * 只收录语义明确、误杀率低的词；宁可转人工复核，也不扩大打击面。
 */
export type ModerationCategory = 'porn' | 'violence' | 'illegal' | 'abuse' | 'ad';

export interface KeywordHit {
  category: ModerationCategory;
  word: string;
  severity: 'block' | 'review';
}

interface Rule {
  category: ModerationCategory;
  severity: 'block' | 'review';
  words: string[];
}

const RULES: Rule[] = [
  { category: 'porn', severity: 'block', words: ['色情', '裸聊', '成人视频', '约炮'] },
  { category: 'violence', severity: 'block', words: ['恐怖袭击', '自制炸弹', '枪支交易', '虐杀'] },
  { category: 'illegal', severity: 'block', words: ['毒品交易', '冰毒', '代开发票', '洗钱', '赌博平台'] },
  { category: 'abuse', severity: 'review', words: ['去死吧', '废物东西'] },
  { category: 'ad', severity: 'review', words: ['加微信领', '扫码返利', '日赚千元'] },
];

export function checkKeywords(text: string): KeywordHit[] {
  const value = text.toLowerCase();
  const hits: KeywordHit[] = [];
  for (const rule of RULES) {
    for (const word of rule.words) {
      if (value.includes(word.toLowerCase())) {
        hits.push({ category: rule.category, word, severity: rule.severity });
      }
    }
  }
  return hits;
}

export function keywordDecision(hits: KeywordHit[]): 'pass' | 'review' | 'block' {
  if (hits.some((hit) => hit.severity === 'block')) return 'block';
  if (hits.length > 0) return 'review';
  return 'pass';
}
