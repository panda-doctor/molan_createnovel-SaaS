/**
 * 结尾验收：确定性检查“问句、省略号、手机/新人物硬钩子、与最近结尾同型”。
 *
 * 这些检查只处理可观察的硬问题；钩子是否自然、是否绑定关系变化，交给审稿模型。
 * 命中硬问题时，调用方只对最后 1–2 段做一次定向修复，不重写全章。
 */
import { beatPromptBlock, type ChapterBeat } from './beat';

export interface EndingIssue {
  code: 'question' | 'ellipsis' | 'new_device' | 'duplicate_tail' | 'duplicate_text';
  severity: 'hard' | 'soft';
  message: string;
}

export interface RecentChapterText {
  chapterIndex: number;
  text: string;
}

/**
 * 检查本章结尾是否大段复写了最近章节。
 * 只比较最后 1600 字，避免人物名/常用短语误报；连续 30 字相同即可判定。
 */
export function inspectDuplicateText(
  text: string,
  previous: RecentChapterText[],
  windowSize = 30,
): EndingIssue[] {
  const normalize = (value: string) => value.replace(/[\s\p{P}\p{S}]/gu, '');
  const current = normalize(text).slice(-1600);
  if (current.length < windowSize) return [];
  for (const item of previous) {
    const prior = normalize(item.text).slice(-4000);
    if (prior.length < windowSize) continue;
    for (let start = 0; start + windowSize <= current.length; start += 1) {
      const snippet = current.slice(start, start + windowSize);
      if (prior.includes(snippet)) {
        return [{
          code: 'duplicate_text',
          severity: 'hard',
          message: `结尾连续 ${windowSize} 字与第${item.chapterIndex}章重复，禁止大段复写`,
        }];
      }
    }
  }
  return [];
}

const NEW_DEVICE = /(短信|微信|电话|手机响|陌生号码|门口站着|突然出现|新的消息)/;

function normalizeTail(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, '').slice(-12);
}

export interface EndingCheckOptions {
  allowQuestionEnding?: boolean;
  allowEllipsisEnding?: boolean;
  allowNewDeviceHook?: boolean;
}

export function inspectEnding(
  text: string,
  beat: ChapterBeat | null | undefined,
  recentEndings: string[] = [],
  options: EndingCheckOptions = {},
): EndingIssue[] {
  const issues: EndingIssue[] = [];
  const trimmed = text.trimEnd();
  if (!trimmed) return [{ code: 'question', severity: 'hard', message: '正文为空，无法判断结尾' }];

  // 问句结尾是否允许由画像决定；默认沿用旧硬门。
  if (!options.allowQuestionEnding && /[?？][”"'』」）)】]*\s*$/.test(trimmed)) {
    issues.push({ code: 'question', severity: 'hard', message: '结尾是疑问句' });
  }

  const hasHook = Boolean(beat?.hook);
  if (!options.allowEllipsisEnding && !hasHook && /(…|\.{3,})\s*$/.test(trimmed)) {
    issues.push({ code: 'ellipsis', severity: 'hard', message: '无钩子章用省略号吊胃口' });
  }
  if (!options.allowNewDeviceHook && !hasHook && NEW_DEVICE.test(trimmed.slice(-120))) {
    issues.push({ code: 'new_device', severity: 'hard', message: '无钩子章用短信/电话/新人物硬造悬念' });
  }

  const tail = normalizeTail(trimmed.slice(-80));
  if (tail && recentEndings.some((previous) => normalizeTail(previous) === tail)) {
    issues.push({ code: 'duplicate_tail', severity: 'hard', message: '结尾与最近章节高度相同' });
  }
  return issues;
}

/** 只重写最后 1–3 段，保留前文；返回的文本由调用方直接替换 selection。 */
export function buildEndingRepairPrompt(args: {
  bookTitle: string;
  chapterIndex: number;
  selection: string;
  beat: ChapterBeat | null | undefined;
  recentEndings: string[];
  issues: EndingIssue[];
  writingProfileBlock?: string;
}): string {
  const { bookTitle, chapterIndex, selection, beat, recentEndings, issues } = args;
  return [
    `你是签约级网文作者。下面是《${bookTitle}》第${chapterIndex}章正文的最后段落（最多三段）。`,
    '只重写给出的最后段落，让本章自然收住；保留前文全部内容与剧情，不要新增人物、线索或新冲突，不要解释、不要标题、不要 Markdown。',
    ...(args.writingProfileBlock ? [args.writingProfileBlock] : []),
    beat ? beatPromptBlock(beat) : '【本章结尾】用具体动作、物件或日常决定收住；禁止疑问句和省略号。',
    `【必须修复】${issues.map((issue) => issue.message).join('；')}`,
    recentEndings.length
      ? `【最近章节结尾（不要复用其句式/意象/道具，禁止连续复写）】\n${recentEndings.join('\n')}`
      : '',
    `【待重写的最后段落】\n${selection}`,
    '只输出重写后的最后段落正文；不要复述前文。',
  ].filter(Boolean).join('\n\n');
}
