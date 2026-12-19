import { DEFAULT_BOOK_FORM, type BookForm } from './newBookValidation';
import type { WritingProfileSelection } from './types';

/**
 * 新建书草稿：把「填了一半的表单 + 创作画像 + 已创建的 bookId + clientToken」留在本地。
 * 刷新、关闭页面或网络中断后可以回到原状态，重复点击也不会重复建书。
 */

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
// v2：完成过的书不再恢复；旧版（v1）草稿会在首次读取时丢弃，避免旧系统流设定继续冒充新书。
export const DRAFT_VERSION = 2;

export interface NewBookDraft {
  version: number;
  form: BookForm;
  /** 创作画像选择；旧草稿没有该字段时按推荐画像回退 */
  profile?: WritingProfileSelection;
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

/** 画像选择允许缺省字段（旧草稿 / 服务端缺失时），只保留字符串字段，避免脏数据进入表单。 */
function normalizeProfile(raw: unknown): WritingProfileSelection | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const pick = (key: string): string | undefined => (
    typeof record[key] === 'string' && String(record[key]).trim() ? String(record[key]).trim() : undefined
  );
  const primary = pick('primary');
  if (!primary) return undefined;
  return {
    primary,
    ...(pick('subgenre') ? { subgenre: pick('subgenre') } : {}),
    ...(pick('platform') ? { platform: pick('platform') } : {}),
    ...(pick('pov') ? { pov: pick('pov') } : {}),
    ...(pick('voice') ? { voice: pick('voice') } : {}),
    ...(pick('pacing') ? { pacing: pick('pacing') } : {}),
    ...(pick('storyDrive') ? { storyDrive: pick('storyDrive') } : {}),
    ...(pick('hookIntensity') ? { hookIntensity: pick('hookIntensity') } : {}),
    ...(pick('targetAudience') ? { targetAudience: pick('targetAudience') } : {}),
    ...(record.source === 'recommended' || record.source === 'user' ? { source: record.source as 'recommended' | 'user' } : {}),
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
    const profile = normalizeProfile(parsed.profile);
    return {
      version: DRAFT_VERSION,
      form: normalizeForm(parsed.form),
      ...(profile ? { profile } : {}),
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
