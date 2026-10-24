import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Check, GitCompare, Save, Sparkles } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import type { BookDetail, ChapterDetail } from '../lib/types';
import { cn, statusMeta } from '../lib/format';
import { clearChapterDraft, loadChapterDraft, saveChapterDraft, type ChapterDraft } from '../lib/chapterDraft';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { Modal } from '../components/ui/Modal';
import { PageError, PageLoading } from '../components/ui/PageState';
import { StatusChip } from '../components/ui/StatusChip';
import { ChapterTree } from '../components/workbench/ChapterTree';
import { ReviewPanel } from '../components/workbench/ReviewPanel';
import { DiffModal } from '../components/workbench/DiffModal';
import { RewriteModal } from '../components/workbench/RewriteModal';

export default function Workbench() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const aiLocked = Boolean(user?.trialExpired);
  const [chapter, setChapter] = useState<ChapterDetail | null>(null);
  const [book, setBook] = useState<BookDetail | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [selection, setSelection] = useState({ start: 0, end: 0, text: '' });
  const [showDiff, setShowDiff] = useState(false);
  const [showRewrite, setShowRewrite] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState('');
  const [chapterLoading, setChapterLoading] = useState(true);
  const [localDraft, setLocalDraft] = useState<ChapterDraft | null>(null);
  const [draftNotice, setDraftNotice] = useState<'restored' | 'stale' | null>(null);
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const loadSeq = useRef(0);
  const skipDraftFlushRef = useRef(false);
  const latestRef = useRef({ chapterId: '', content: '', baseUpdatedAt: '', dirty: false });

  const { pendingHref, cancel: cancelLeave } = useUnsavedGuard(dirty || Boolean(conflict));

  useEffect(() => {
    latestRef.current = {
      chapterId: chapter?.id ?? '',
      content,
      baseUpdatedAt: chapter?.updatedAt ?? '',
      dirty,
    };
  }, [chapter, content, dirty]);

  /** 把服务端章节与本地草稿合并：base 一致才自动恢复，落后时交给作者选择。 */
  const hydrate = useCallback((detail: ChapterDetail) => {
    setChapter(detail);
    const draft = loadChapterDraft(detail.id);
    if (draft && draft.content !== detail.content) {
      setLocalDraft(draft);
      if (draft.baseUpdatedAt === detail.updatedAt) {
        setContent(draft.content);
        setDirty(true);
        setDraftNotice('restored');
      } else {
        setContent(detail.content);
        setDirty(false);
        setDraftNotice('stale');
      }
      return;
    }
    if (draft) clearChapterDraft(detail.id);
    setContent(detail.content);
    setDirty(false);
    setLocalDraft(null);
    setDraftNotice(null);
  }, []);

  const loadChapter = useCallback(async () => {
    const seq = ++loadSeq.current;
    setChapterLoading(true);
    setError('');
    setConflict('');
    setDraftNotice(null);
    setLocalDraft(null);
    setSavedAt(null);
    setSelection({ start: 0, end: 0, text: '' });
    try {
      const detail = await api.chapter(id);
      if (seq !== loadSeq.current) return;
      hydrate(detail);
      setChapterLoading(false);
      const detailBook = await api.book(detail.bookId).catch(() => null);
      if (seq === loadSeq.current) setBook(detailBook);
    } catch (caught) {
      if (seq !== loadSeq.current) return;
      setError(caught instanceof ApiError ? caught.message : '章节加载失败，请稍后重试');
      setChapterLoading(false);
    }
  }, [id, hydrate]);

  useEffect(() => {
    // 切到另一章前先把上一章的未保存内容落盘，避免快速点击时丢掉最后一段
    const previous = latestRef.current;
    if (previous.chapterId && previous.chapterId !== id && previous.dirty) {
      saveChapterDraft(previous.chapterId, {
        content: previous.content,
        baseUpdatedAt: previous.baseUpdatedAt,
      });
    }
    skipDraftFlushRef.current = false;
    setChapter(null);
    setContent('');
    setDirty(false);
    void loadChapter();
    return () => { loadSeq.current += 1; };
  }, [id, loadChapter]);

  // 内容变化后写本地草稿；服务端保存成功后会被清理
  useEffect(() => {
    if (!chapter || !dirty) return;
    const timer = setTimeout(() => {
      saveChapterDraft(chapter.id, { content, baseUpdatedAt: chapter.updatedAt });
    }, 600);
    return () => clearTimeout(timer);
  }, [chapter, content, dirty]);

  // 组件卸载时 flush 一次，覆盖浏览器后退等无法拦截的路径
  useEffect(() => () => {
    const latest = latestRef.current;
    if (!latest.chapterId || !latest.dirty || skipDraftFlushRef.current) return;
    saveChapterDraft(latest.chapterId, {
      content: latest.content,
      baseUpdatedAt: latest.baseUpdatedAt,
    });
  }, []);

  /** 后台摘要重算完成后回填，避免"记忆待更新"一直挂着。最多轮询 5 次。 */
  const pollSummary = useCallback(async (chapterId: string) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      const fresh = await api.chapter(chapterId).catch(() => null);
      if (!fresh) return;
      setChapter((prev) => (prev && prev.id === fresh.id
        ? { ...prev, summary: fresh.summary, summaryStale: fresh.summaryStale }
        : prev));
      if (!fresh.summaryStale) return;
    }
  }, []);

  /**
   * 保存正文。force=true 时不带 updatedAt，用于冲突后"保留我的版本"。
   * 服务端返回 409 说明其他窗口已写入，自动保存必须停下等作者决策。
   */
  const save = useCallback(async (force = false): Promise<boolean> => {
    if (!chapter || !dirty) return true;
    setSaving(true);
    try {
      const result = await api.saveChapter(
        chapter.id, content, '工作台自动保存', force ? undefined : chapter.updatedAt,
      );
      setDirty(false);
      setSavedAt(new Date());
      setConflict('');
      clearChapterDraft(chapter.id);
      setLocalDraft(null);
      setDraftNotice(null);
      setChapter((prev) => (prev
        ? { ...prev, updatedAt: result.updatedAt, wordCount: result.wordCount, summaryStale: result.summaryStale }
        : prev));
      if (result.summaryStale) void pollSummary(chapter.id);
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setConflict(caught.message);
      } else {
        setError(String((caught as Error).message));
      }
      return false;
    } finally {
      setSaving(false);
    }
  }, [chapter, content, dirty, pollSummary]);

  useEffect(() => {
    if (!dirty || conflict) return;
    const timer = setTimeout(() => { void save(); }, 1600);
    return () => clearTimeout(timer);
  }, [content, dirty, save, conflict]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [save]);

  const wordCount = useMemo(() => content.replace(/\s/g, '').length, [content]);
  const status = chapter?.status ?? 'planned';

  const captureSelection = () => {
    const node = textareaRef.current;
    if (!node) return;
    const text = content.slice(node.selectionStart, node.selectionEnd).trim();
    setSelection({ start: node.selectionStart, end: node.selectionEnd, text });
  };

  const applyRewrite = (text: string) => {
    const next = `${content.slice(0, selection.start)}${text}${content.slice(selection.end)}`;
    setContent(next);
    setDirty(true);
    setSelection({ start: 0, end: 0, text: '' });
  };

  const approve = async () => {
    if (!chapter) return;
    if (!(await save())) return;
    await api.approve(chapter.id);
    setChapter((prev) => (prev ? { ...prev, status: 'approved' } : prev));
  };

  const reloadLatest = async () => {
    if (!chapter) return;
    try {
      const fresh = await api.chapter(chapter.id);
      clearChapterDraft(chapter.id);
      setChapter(fresh);
      setContent(fresh.content);
      setDirty(false);
      setConflict('');
      setLocalDraft(null);
      setDraftNotice(null);
      setSavedAt(null);
      setSelection({ start: 0, end: 0, text: '' });
    } catch (caught) {
      setError(String((caught as Error).message));
    }
  };

  const refreshSummary = async () => {
    if (!chapter) return;
    setSummaryRefreshing(true);
    try {
      const result = await api.refreshSummary(chapter.id);
      setChapter((prev) => (prev ? { ...prev, summary: result.summary, summaryStale: result.summaryStale } : prev));
    } catch (caught) {
      setError(String((caught as Error).message));
    } finally {
      setSummaryRefreshing(false);
    }
  };

  const discardLocalDraft = () => {
    if (!chapter) return;
    clearChapterDraft(chapter.id);
    setLocalDraft(null);
    setDraftNotice(null);
    setContent(chapter.content);
    setDirty(false);
  };

  const acceptStaleDraft = () => {
    if (!localDraft) return;
    setContent(localDraft.content);
    setDirty(true);
    setDraftNotice('restored');
  };

  const leaveWithoutSaving = () => {
    if (!pendingHref) return;
    if (chapter) clearChapterDraft(chapter.id);
    skipDraftFlushRef.current = true;
    setDirty(false);
    setLocalDraft(null);
    setDraftNotice(null);
    cancelLeave();
    navigate(pendingHref);
  };

  if (!chapter) {
    if (chapterLoading) return <PageLoading label="正在打开章节" />;
    return (
      <PageError
        title="无法打开章节"
        message={error || '章节不存在或已被删除'}
        onRetry={() => void loadChapter()}
        backTo="/app"
        backLabel="返回书架"
      />
    );
  }

  return (
    <div className="flex h-[calc(100vh-4rem)] overflow-hidden">
      <ChapterTree book={book} currentId={chapter.id} />

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b border-ink/8 bg-paper/80 px-5 py-2.5 backdrop-blur-sm">
          <Link to={`/app/books/${chapter.bookId}`} className="rounded-lg p-1.5 text-ink-soft transition hover:bg-ink/5">
            <ArrowLeft size={16} />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-[14px] font-medium">{chapter.title}</h1>
            <p className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-faint">
              <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta(status).dot)} />
              第 {chapter.chapterIndex} 章 · {wordCount.toLocaleString('zh-CN')} 字
              {chapter.humanEdited ? ' · 已人工修订' : ''}
            </p>
          </div>

          <span className="ml-auto text-[11.5px] text-ink-faint">
            {saving ? '保存中…' : dirty ? '未保存' : savedAt ? `已保存 ${savedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '已同步'}
          </span>
          {chapter.summaryStale ? (
            <span className="chip border-clay/25 bg-clay/[0.07] text-clay">记忆待更新</span>
          ) : null}
          <StatusChip status={status} />
          <button
            onClick={() => setShowDiff(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 px-2.5 text-[12px] transition hover:border-teal-500/40"
          >
            <GitCompare size={13} /> 版本
          </button>
          <button
            onClick={approve}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-600 px-2.5 text-[12px] font-medium text-white transition hover:bg-teal-500"
          >
            <Check size={13} /> 通过本章
          </button>
        </header>

        {error ? <p className="border-b border-brick/20 bg-brick/5 px-5 py-2 text-[12px] text-brick">{error}</p> : null}

        {conflict ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-clay/25 bg-clay/[0.06] px-5 py-2 text-[12px] text-clay">
            <span>{conflict}（本地草稿已保存，离开前会提示）</span>
            <button
              onClick={() => void reloadLatest()}
              className="rounded-lg border border-clay/30 bg-white/70 px-2.5 py-1 text-[11.5px] transition hover:bg-white"
            >
              载入最新版本
            </button>
            <button
              onClick={() => void save(true)}
              className="rounded-lg border border-clay/30 bg-white/70 px-2.5 py-1 text-[11.5px] transition hover:bg-white"
            >
              保留我的版本
            </button>
          </div>
        ) : null}

        {localDraft && draftNotice ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-teal-600/20 bg-teal-600/[0.05] px-5 py-2 text-[12px] text-teal-800">
            <Save size={13} />
            <span>
              {draftNotice === 'restored'
                ? `已恢复 ${new Date(localDraft.savedAt).toLocaleString('zh-CN', {
                  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
                })} 的本地草稿`
                : '本地草稿基于较早版本，可能覆盖他人修改'}
            </span>
            {draftNotice === 'stale' ? (
              <button
                onClick={acceptStaleDraft}
                className="rounded-lg border border-teal-600/30 bg-white/70 px-2.5 py-1 text-[11.5px] transition hover:bg-white"
              >
                用本地草稿覆盖
              </button>
            ) : null}
            <button
              onClick={discardLocalDraft}
              className="rounded-lg border border-teal-600/30 bg-white/70 px-2.5 py-1 text-[11.5px] transition hover:bg-white"
            >
              丢弃本地草稿
            </button>
          </div>
        ) : null}

        {selection.text ? (
          <div className="flex items-center gap-3 border-b border-teal-600/15 bg-teal-600/[0.05] px-5 py-2 text-[12px] text-teal-800">
            已选 {selection.text.length} 字
            {aiLocked ? (
              <span className="text-ink-faint">试用已结束：仍可手动改稿，AI 重写需升级方案</span>
            ) : (
              <>
                <button
                  onClick={() => setShowRewrite(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-teal-500"
                >
                  <Sparkles size={12} /> 局部重写
                </button>
                <span className="text-ink-faint">只改这一段，其余内容保持不变</span>
              </>
            )}
          </div>
        ) : null}

        <div className="flex-1 overflow-auto bg-paper-deep/30">
          <div className="mx-auto max-w-[780px] px-8 py-10">
            <div className="editor-paper rounded-2xl border border-ink/8 bg-white px-10 py-9 shadow-paper">
              <textarea
                ref={textareaRef}
                value={content}
                onChange={(event) => { setContent(event.target.value); setDirty(true); }}
                onSelect={captureSelection}
                onKeyUp={captureSelection}
                onMouseUp={captureSelection}
                spellCheck={false}
                className="min-h-[62vh] w-full resize-none border-0 bg-transparent p-0 font-serif text-[16.5px] leading-[2.05] text-ink/90 outline-hidden placeholder:text-ink-faint"
                placeholder="正文将在这里出现。你也可以直接开始写。"
              />
            </div>
            <p className="mt-4 text-center text-[11px] text-ink-faint">
              自动保存 · ⌘/Ctrl + S 立即保存 · 选中一段可局部重写
            </p>
          </div>
        </div>
      </section>

      <ReviewPanel
        chapter={chapter}
        summaryRefreshing={summaryRefreshing}
        onRefreshSummary={() => void refreshSummary()}
        onLocate={(text) => {
          const index = content.indexOf(text);
          if (index >= 0) {
            textareaRef.current?.focus();
            textareaRef.current?.setSelectionRange(index, index + text.length);
          }
        }}
      />

      <DiffModal
        open={showDiff}
        onClose={() => setShowDiff(false)}
        chapterId={chapter.id}
        currentContent={content}
        onRollback={(text, updatedAt) => {
          // 回滚已落库，只需同步本地状态；再标脏会额外生成一条 human 版本
          clearChapterDraft(chapter.id);
          setContent(text);
          setDirty(false);
          setLocalDraft(null);
          setDraftNotice(null);
          setChapter((prev) => (prev ? { ...prev, updatedAt, summaryStale: true } : prev));
          setConflict('');
          void pollSummary(chapter.id);
        }}
      />
      <RewriteModal
        open={showRewrite}
        onClose={() => setShowRewrite(false)}
        chapterId={chapter.id}
        selection={selection.text}
        onApply={applyRewrite}
      />
      <Modal
        open={Boolean(pendingHref)}
        onClose={cancelLeave}
        title="有未保存的修改"
        subtitle="离开后本次修改将从本地草稿中移除"
        width="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-[13px] leading-relaxed text-ink-soft">
            当前章节还有未保存内容。可以留在本页继续编辑，或放弃本次修改并离开。
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={cancelLeave}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20"
            >
              留在本页
            </button>
            <button
              onClick={leaveWithoutSaving}
              className="inline-flex h-9 items-center rounded-xl bg-brick px-4 text-[13px] font-medium text-white transition hover:bg-brick/90"
            >
              放弃修改并离开
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
