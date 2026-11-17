import { DEFAULT_BOOK_FORM, type BookForm } from './newBookValidation';

/**
 * 新建书草稿：把「填了一半的表单 + 已创建的 bookId + clientToken」留在本地。
 * 刷新、关闭页面或网络中断后可以回到原状态，重复点击也不会重复建书。
 */

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
// v2：完成过的书不再恢复；旧版（v1）草稿会在首次读取时丢弃，避免旧系统流设定继续冒充新书。
export const DRAFT_VERSION = 2;

export interface NewBookDraft {
  version: number;
  form: BookForm;
  /** 1=表单 2=设定卡 3=卷结构 */
  step: number;
  bookId: string;
  jobId: string;
  clientToken: string;
  /** 已生成 canon 的书不再作为“新书草稿”恢复 */
  completed?: boolean;
  savedAt: number;
}

const keyOf = (userId: string) => `molan:new-book:${userId}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // 隐私模式或禁用存储时不影响主流程
    return null;
  }
}

function normalizeForm(raw: Partial<BookForm> | null | undefined): BookForm {
  return {
    ...DEFAULT_BOOK_FORM,
    ...(raw ?? {}),
    totalChapters: Number(raw?.totalChapters ?? DEFAULT_BOOK_FORM.totalChapters),
    volumeSize: Number(raw?.volumeSize ?? DEFAULT_BOOK_FORM.volumeSize),
    wordsPerChapter: Number(raw?.wordsPerChapter ?? DEFAULT_BOOK_FORM.wordsPerChapter),
  };
}

export function loadDraft(userId: string, nowMs: number = Date.now()): NewBookDraft | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(keyOf(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NewBookDraft>;
    if (parsed.version !== DRAFT_VERSION || typeof parsed.savedAt !== 'number') {
      store.removeItem(keyOf(userId));
      return null;
    }
    if (nowMs - parsed.savedAt > DRAFT_TTL_MS || parsed.completed === true) {
      store.removeItem(keyOf(userId));
      return null;
    }
    return {
      version: DRAFT_VERSION,
      form: normalizeForm(parsed.form),
      step: Number(parsed.step) >= 1 && Number(parsed.step) <= 3 ? Number(parsed.step) : 1,
      bookId: typeof parsed.bookId === 'string' ? parsed.bookId : '',
      jobId: typeof parsed.jobId === 'string' ? parsed.jobId : '',
      clientToken: typeof parsed.clientToken === 'string' ? parsed.clientToken : '',
      completed: false,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function saveDraft(userId: string, draft: Omit<NewBookDraft, 'version' | 'savedAt'>): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(keyOf(userId), JSON.stringify({
      ...draft,
      version: DRAFT_VERSION,
      savedAt: Date.now(),
    } satisfies NewBookDraft));
  } catch {
    // 配额满了就放弃写入，不影响生成流程
  }
}

export function clearDraft(userId: string): void {
  storage()?.removeItem(keyOf(userId));
}

/** 首次进入生成流程时一次性生成，之后持久化在草稿里，重复点击才会命中同一本书。 */
export function newClientToken(): string {
  const cryptoApi = typeof crypto !== 'undefined' ? crypto : null;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `nb-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
