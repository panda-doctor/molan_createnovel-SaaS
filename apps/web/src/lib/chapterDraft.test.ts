import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAPTER_DRAFT_TTL_MS,
  CHAPTER_DRAFT_VERSION,
  clearChapterDraft,
  loadChapterDraft,
  saveChapterDraft,
} from './chapterDraft';

class MemoryStorage {
  private map = new Map<string, string>();

  get length(): number { return this.map.size; }

  clear(): void { this.map.clear(); }

  getItem(key: string): string | null { return this.map.get(key) ?? null; }

  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }

  removeItem(key: string): void { this.map.delete(key); }

  setItem(key: string, value: string): void { this.map.set(key, value); }
}

function withStorage(): MemoryStorage {
  const store = new MemoryStorage();
  vi.stubGlobal('window', { localStorage: store });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chapterDraft', () => {
  it('写入后可按原样读回', () => {
    withStorage();
    saveChapterDraft('chapter-1', { content: '第一段正文', baseUpdatedAt: '2026-10-24T10:00:00.000Z' });

    const draft = loadChapterDraft('chapter-1');
    expect(draft?.version).toBe(CHAPTER_DRAFT_VERSION);
    expect(draft?.content).toBe('第一段正文');
    expect(draft?.baseUpdatedAt).toBe('2026-10-24T10:00:00.000Z');
    expect(draft?.savedAt).toBeTypeOf('number');
  });

  it('允许保存空正文，便于恢复“清空后离开”的场景', () => {
    withStorage();
    saveChapterDraft('chapter-empty', { content: '', baseUpdatedAt: 'v1' });
    expect(loadChapterDraft('chapter-empty')?.content).toBe('');
  });

  it('clear 后不再返回草稿', () => {
    withStorage();
    saveChapterDraft('chapter-2', { content: '正文', baseUpdatedAt: 'v1' });
    clearChapterDraft('chapter-2');
    expect(loadChapterDraft('chapter-2')).toBeNull();
  });

  it('超过 TTL 的草稿会被清理', () => {
    const store = withStorage();
    saveChapterDraft('chapter-3', { content: '旧草稿', baseUpdatedAt: 'v1' });
    expect(loadChapterDraft('chapter-3', Date.now() + CHAPTER_DRAFT_TTL_MS + 1)).toBeNull();
    expect(store.getItem('molan:chapter-draft:chapter-3')).toBeNull();
  });

  it('版本不匹配的草稿会被清理', () => {
    const store = withStorage();
    store.setItem('molan:chapter-draft:chapter-4', JSON.stringify({
      version: 99,
      content: '旧版本',
      baseUpdatedAt: 'v1',
      savedAt: Date.now(),
    }));
    expect(loadChapterDraft('chapter-4')).toBeNull();
    expect(store.getItem('molan:chapter-draft:chapter-4')).toBeNull();
  });

  it('损坏的 JSON 不会抛错', () => {
    const store = withStorage();
    store.setItem('molan:chapter-draft:chapter-5', '{not-json');
    expect(loadChapterDraft('chapter-5')).toBeNull();
  });

  it('存储不可用时静默跳过', () => {
    vi.stubGlobal('window', undefined);
    expect(() => saveChapterDraft('chapter-6', { content: '正文', baseUpdatedAt: 'v1' })).not.toThrow();
    expect(loadChapterDraft('chapter-6')).toBeNull();
    expect(() => clearChapterDraft('chapter-6')).not.toThrow();
  });

  it('未来时间戳视为无效，避免系统时间异常导致草稿永不过期', () => {
    const store = withStorage();
    store.setItem('molan:chapter-draft:chapter-7', JSON.stringify({
      version: CHAPTER_DRAFT_VERSION,
      content: '未来草稿',
      baseUpdatedAt: 'v1',
      savedAt: Date.now() + 5 * 60_000,
    }));
    expect(loadChapterDraft('chapter-7')).toBeNull();
  });
});