import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check, GitCompare, Loader2, Sparkles } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import type { BookDetail, ChapterDetail } from '../lib/types';
import { cn, statusMeta } from '../lib/format';
import { StatusChip } from '../components/ui/StatusChip';
import { ChapterTree } from '../components/workbench/ChapterTree';
import { ReviewPanel } from '../components/workbench/ReviewPanel';
import { DiffModal } from '../components/workbench/DiffModal';
import { RewriteModal } from '../components/workbench/RewriteModal';

export default function Workbench() {
  const { id = '' } = useParams();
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
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    api.chapter(id).then(async (detail) => {
      if (cancelled) return;
      setChapter(detail);
      setContent(detail.content);
      setDirty(false);
      const detailBook = await api.book(detail.bookId).catch(() => null);
      if (!cancelled) setBook(detailBook);
    }).catch((caught) => setError(String(caught.message ?? '加载失败')));
    return () => { cancelled = true; };
  }, [id]);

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
      setChapter(fresh);
      setContent(fresh.content);
      setDirty(false);
      setConflict('');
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

  if (!chapter) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center text-[13px] text-ink-faint">
        {error ? <span className="text-brick">{error}</span> : <><Loader2 size={16} className="mr-2 animate-spin" /> 正在打开章节</>}
      </div>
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
            <span>{conflict}</span>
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
          setContent(text);
          setDirty(false);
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
    </div>
  );
}
