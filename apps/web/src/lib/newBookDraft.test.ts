import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BOOK_FORM } from './newBookValidation';
import { DRAFT_TTL_MS, DRAFT_VERSION, clearDraft, loadDraft, newClientToken, saveDraft } from './newBookDraft';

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

const draft = {
  form: { ...DEFAULT_BOOK_FORM, title: '草稿书', topic: '足够长的主题说明，用于草稿恢复测试' },
  step: 2,
  bookId: 'book-1',
  jobId: 'job-1',
  clientToken: 'token-1',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('newBookDraft', () => {
  it('写入后可按原样读回', () => {
    withStorage();
    saveDraft('user-1', draft);
    const loaded = loadDraft('user-1');
    expect(loaded?.form.title).toBe('草稿书');
    expect(loaded?.step).toBe(2);
    expect(loaded?.bookId).toBe('book-1');
    expect(loaded?.jobId).toBe('job-1');
    expect(loaded?.clientToken).toBe('token-1');
    expect(typeof loaded?.savedAt).toBe('number');
  });

  it('不同用户互不覆盖', () => {
    withStorage();
    saveDraft('user-1', draft);
    saveDraft('user-2', { ...draft, bookId: 'book-2' });
    expect(loadDraft('user-1')?.bookId).toBe('book-1');
    expect(loadDraft('user-2')?.bookId).toBe('book-2');
  });

  it('恰好 24 小时仍有效，超过 1 毫秒即过期并清理', () => {
    withStorage();
    saveDraft('user-1', draft);
    const loaded = loadDraft('user-1');
    expect(loaded).toBeTruthy();

    expect(loadDraft('user-1', loaded!.savedAt + DRAFT_TTL_MS)).toBeTruthy();
    expect(loadDraft('user-1', loaded!.savedAt + DRAFT_TTL_MS + 1)).toBeNull();
  });

  it('损坏或版本不符的草稿直接丢弃', () => {
    const store = withStorage();
    store.setItem('molan:new-book:user-1', '{"oops":true}');
    expect(loadDraft('user-1')).toBeNull();

    store.setItem('molan:new-book:user-1', JSON.stringify({ ...draft, version: 99, savedAt: Date.now() }));
    expect(loadDraft('user-1')).toBeNull();
  });

  it('旧版 v1 草稿与已完成草稿都不再恢复', () => {
    const store = withStorage();
    store.setItem('molan:new-book:user-1', JSON.stringify({
      ...draft,
      version: 1,
      savedAt: Date.now(),
    }));
    expect(loadDraft('user-1')).toBeNull();

    saveDraft('user-1', { ...draft, completed: true });
    expect(loadDraft('user-1')).toBeNull();
    expect(DRAFT_VERSION).toBe(2);
  });

  it('默认建书表单不再预选系统流', () => {
    expect(DEFAULT_BOOK_FORM.genre).toBe('');
  });

  it('创作画像选择随草稿一起保存并按原样读回', () => {
    withStorage();
    saveDraft('user-1', {
      ...draft,
      profile: { primary: 'fantasy', subgenre: 'xianxia', pov: 'third_person_limited', source: 'user' },
    });
    const loaded = loadDraft('user-1');
    expect(loaded?.profile).toMatchObject({
      primary: 'fantasy',
      subgenre: 'xianxia',
      pov: 'third_person_limited',
      source: 'user',
    });
  });

  it('损坏或缺失 primary 的画像在读取时丢弃，不影响其余草稿字段', () => {
    const store = withStorage();
    store.setItem('molan:new-book:user-1', JSON.stringify({
      ...draft,
      version: DRAFT_VERSION,
      savedAt: Date.now(),
      profile: { pov: 'first_person' },
    }));
    const loaded = loadDraft('user-1');
    expect(loaded?.profile).toBeUndefined();
    expect(loaded?.form.title).toBe('草稿书');
  });

  it('clearDraft 后不再恢复', () => {
    withStorage();
    saveDraft('user-1', draft);
    clearDraft('user-1');
    expect(loadDraft('user-1')).toBeNull();
  });

  it('没有 window（服务端/隐私模式）时不抛错', () => {
    vi.stubGlobal('window', undefined);
    expect(loadDraft('user-1')).toBeNull();
    expect(() => saveDraft('user-1', draft)).not.toThrow();
  });

  it('clientToken 每次生成都不同', () => {
    expect(newClientToken()).not.toBe(newClientToken());
    expect(newClientToken().length).toBeGreaterThan(8);
  });
});
