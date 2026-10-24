/**
 * 章节本地草稿：正文是用户唯一资产，任何导致页面卸载的路径都要有兜底。
 * 与服务端保存的区别：这里只做「最后一段未保存内容」的本地快照，不代替服务端版本链。
 */

export const CHAPTER_DRAFT_VERSION = 1;
export const CHAPTER_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ChapterDraft {
  version: number;
  content: string;
  /** 草稿基于的服务端 updatedAt，用于判断是否落后于服务端 */
  baseUpdatedAt: string;
  savedAt: number;
}

const keyOf = (chapterId: string) => `molan:chapter-draft:${chapterId}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // 隐私模式或禁用存储时不影响主流程
    return null;
  }
}

export function loadChapterDraft(chapterId: string, nowMs: number = Date.now()): ChapterDraft | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(keyOf(chapterId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChapterDraft>;
    if (
      parsed.version !== CHAPTER_DRAFT_VERSION
      || typeof parsed.content !== 'string'
      || typeof parsed.baseUpdatedAt !== 'string'
      || typeof parsed.savedAt !== 'number'
    ) {
      store.removeItem(keyOf(chapterId));
      return null;
    }
    // 超过 TTL 或时间戳明显来自未来（系统时间被改过）都视为无效
    if (nowMs - parsed.savedAt > CHAPTER_DRAFT_TTL_MS || parsed.savedAt > nowMs + 60_000) {
      store.removeItem(keyOf(chapterId));
      return null;
    }
    return {
      version: CHAPTER_DRAFT_VERSION,
      content: parsed.content,
      baseUpdatedAt: parsed.baseUpdatedAt,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function saveChapterDraft(
  chapterId: string,
  input: { content: string; baseUpdatedAt: string },
): void {
  const store = storage();
  if (!store) return;
  try {
    const draft: ChapterDraft = {
      version: CHAPTER_DRAFT_VERSION,
      content: input.content,
      baseUpdatedAt: input.baseUpdatedAt,
      savedAt: Date.now(),
    };
    store.setItem(keyOf(chapterId), JSON.stringify(draft));
  } catch {
    // 配额满了就放弃写入，不影响编辑与服务端保存
  }
}

export function clearChapterDraft(chapterId: string): void {
  storage()?.removeItem(keyOf(chapterId));
}