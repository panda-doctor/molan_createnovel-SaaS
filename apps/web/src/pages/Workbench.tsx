import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, AlertTriangle, Check, GitCompare, ListTree, Loader2, MessageSquareText, RefreshCw, Save, Sparkles, Square, Undo2, X } from 'lucide-react';
import { ApiError, api, errorText } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import type { BookDetail, ChapterDetail, JobErrorCode } from '../lib/types';
import { cn, statusMeta } from '../lib/format';
import { clearChapterDraft, loadChapterDraft, saveChapterDraft, type ChapterDraft } from '../lib/chapterDraft';
import {
  findActiveChapterJob,
  isChapterGenerating,
  shouldHydrateAfterJob,
  shouldShowJobError,
  type ChapterGenerationState,
} from '../lib/chapterGeneration';
import { replaceSelection } from '../lib/rewrite';
import { useJobStream } from '../hooks/useJobStream';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { QuotaExhaustedDialog } from '../components/billing/QuotaExhaustedDialog';
import { UpgradeDialog } from '../components/billing/UpgradeDialog';
import { PageError, PageLoading } from '../components/ui/PageState';
import { StatusChip } from '../components/ui/StatusChip';
import { ChapterTree } from '../components/workbench/ChapterTree';
import { ReviewPanel } from '../components/workbench/ReviewPanel';
import { DiffModal } from '../components/workbench/DiffModal';
import { RewriteModal } from '../components/workbench/RewriteModal';

/**
 * 生成追溯徽标：显示这一章用的是哪一版提示词、以及实际注入了哪些记忆。
 * 数据来自生成侧写入的 prompt_versions_json / memory_json（不含正文，无隐私面）。
 */
function promptBadge(input: {
  promptHash?: string | null;
  promptVersions?: unknown;
  memory?: unknown;
}): { label: string; title: string } | null {
  const versions = (input.promptVersions ?? null) as Record<string, { version?: number }> | null;
  const memory = (input.memory ?? null) as {
    volumeSummaries?: number; recentChapters?: number; characterStates?: number;
    chars?: Record<string, number>;
  } | null;
  if (!versions && !memory && !input.promptHash) return null;

  const overrides = versions ? Object.entries(versions) : [];
  const lines: string[] = [];
  if (overrides.length > 0) {
    lines.push('已覆盖的提示词段：');
    for (const [key, value] of overrides) lines.push(`  ${key} v${value.version ?? '?'}`);
  } else {
    lines.push('提示词：全部使用代码默认值');
  }
  if (memory) {
    lines.push(
      `注入记忆：卷概要 ${memory.volumeSummaries ?? 0} 卷 · 近期摘要 ${memory.recentChapters ?? 0} 章 · 人物状态 ${memory.characterStates ?? 0} 人`,
    );
    if (memory.chars) {
      const c = memory.chars;
      lines.push(`各段字数：设定 ${c.canon} · 人物 ${c.cast} · 前情 ${c.previous} · 卷概要 ${c.volumeSummaries} · 细纲 ${c.outline} · 红线 ${c.redline}`);
    }
  }
  if (input.promptHash) lines.push(`提示词指纹 ${String(input.promptHash).slice(0, 12)}`);

  return {
    label: overrides.length > 0 ? `提示词 +${overrides.length} 项覆盖` : '提示词 默认',
    title: lines.join('\n'),
  };
}

const JOB_FAILURE_HINT: Partial<Record<JobErrorCode, string>> = {
  blueprint_failed: '卷蓝图生成失败（模型输出被截断或格式不合格）。已有卷计划会继续复用，可直接重试；持续失败请检查模型 Key/余额或更换模型。',
  blueprint_incomplete: '卷蓝图缺少章节或字段不合格，已有正文未改变。请重试生成蓝图，或检查模型设置。',
  llm_auth: '模型 Key 无效或已过期，请到模型设置重新绑定。',
  llm_budget: '模型输出预算耗尽，通常是思考模式占用或模型上限过低；请更换模型或调整设置。',
  llm_rate_limit: '模型请求过于频繁，请稍后重试。',
  llm_timeout: '模型请求超时，原正文已保留，可直接重试。',
  llm_empty: '模型没有返回正文，原正文已保留，可直接重试。',
  moderation_blocked: '内容未通过安全审核，请调整本章任务或设定后重试。',
};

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
  const [errorSource, setErrorSource] = useState<'general' | 'regenerate'>('general');
  const [conflict, setConflict] = useState('');
  const [chapterLoading, setChapterLoading] = useState(true);
  const [localDraft, setLocalDraft] = useState<ChapterDraft | null>(null);
  const [draftNotice, setDraftNotice] = useState<'restored' | 'stale' | null>(null);
  const [summaryRefreshing, setSummaryRefreshing] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveConfirmOpen, setApproveConfirmOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [rejectError, setRejectError] = useState('');
  const [generation, setGeneration] = useState<ChapterGenerationState | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'chapters' | 'review' | null>(null);
  const chapterJob = useJobStream(generation?.jobId ?? null);
  const isCurrentChapterGenerating = isChapterGenerating(generation, chapter?.id);

  useEffect(() => {
    currentChapterIdRef.current = chapter?.id ?? null;
  }, [chapter?.id]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const loadSeq = useRef(0);
  const skipDraftFlushRef = useRef(false);
  const latestRef = useRef({ chapterId: '', content: '', baseUpdatedAt: '', dirty: false });
  const currentChapterIdRef = useRef<string | null>(null);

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
    // 刷新页面会丢失内存里的 generation；从最近任务里恢复当前章节仍在跑的重生成
    if (!chapter || generation) return;
    let cancelled = false;
    void api.jobs(chapter.bookId).then((jobs) => {
      if (cancelled) return;
      const active = findActiveChapterJob(jobs, chapter.chapterIndex);
      if (active) {
        setGeneration({
          jobId: active.id,
          chapterId: chapter.id,
          chapterIndex: chapter.chapterIndex,
        });
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [chapter, generation]);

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
        ? {
          ...prev,
          updatedAt: result.updatedAt,
          wordCount: result.wordCount,
          summaryStale: result.summaryStale,
          qc: result.qc,
          metrics: result.metrics,
          humanEdited: true,
        }
        : prev));
      if (result.summaryStale) void pollSummary(chapter.id);
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setConflict(caught.message);
      } else {
        setError(errorText(caught, '保存失败，请稍后重试'));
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

  const applyRewrite = (text: string): boolean => {
    const next = replaceSelection(content, selection, text);
    if (next === null) {
      setError('选区已变化，请重新选择要改写的段落');
      return false;
    }
    setContent(next);
    setDirty(true);
    setSelection({ start: 0, end: 0, text: '' });
    return true;
  };

  const approve = async (): Promise<boolean> => {
    if (!chapter) return false;
    if (!(await save())) return false;
    setApproving(true);
    setError('');
    try {
      await api.approve(chapter.id);
      setChapter((prev) => (prev ? { ...prev, status: 'approved', reviewNote: '' } : prev));
      return true;
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '批准失败，请稍后重试');
      return false;
    } finally {
      setApproving(false);
    }
  };

  const reject = async () => {
    if (!chapter) return;
    if (!(await save())) return;
    setRejecting(true);
    setRejectError('');
    try {
      const result = await api.rejectChapter(chapter.id, rejectReason.trim());
      setChapter((prev) => (prev ? { ...prev, status: 'needs_review', reviewNote: result.reviewNote } : prev));
      setRejectOpen(false);
      setRejectReason('');
    } catch (caught) {
      setRejectError(caught instanceof ApiError ? caught.message : '打回失败，请稍后重试');
    } finally {
      setRejecting(false);
    }
  };

  const regenerate = async () => {
    if (!chapter || dirty || generation) return;
    setError('');
    try {
      const result = await api.regenerateChapter(chapter.id);
      setGeneration({ jobId: result.jobId, chapterId: chapter.id, chapterIndex: chapter.chapterIndex });
    } catch (caught) {
      if (caught instanceof ApiError && (caught.code === 'daily_limit' || caught.code === 'plan_required')) {
        setQuotaOpen(true);
        return;
      }
      setError(caught instanceof ApiError ? caught.message : '重生成失败，请稍后重试');
      setErrorSource('regenerate');
    }
  };

  /** 停止当前章节重生成：本次额度会被释放，正文保持原样。 */
  const stopChapterJob = async () => {
    if (!generation) return;
    setStopBusy(true);
    try {
      await api.cancelJob(generation.jobId);
      setGeneration(null);
      setStopOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '取消失败，请稍后重试');
    } finally {
      setStopBusy(false);
    }
  };

  useEffect(() => {
    if (!generation || !chapter || !chapterJob) return;
    const targetChapterId = generation.chapterId;
    if (chapterJob.status === 'succeeded') {
      clearChapterDraft(targetChapterId);
      setGeneration(null);
      if (!shouldHydrateAfterJob(generation, chapter.id)) return;
      void api.chapter(targetChapterId).then((fresh) => {
        // 请求期间用户可能已切换到别的章节，不能把旧章正文写进新页面
        if (currentChapterIdRef.current === targetChapterId) hydrate(fresh);
      }).catch(() => {
        setError('重生成完成，但刷新章节失败，请手动刷新');
      });
    } else if (chapterJob.status === 'failed') {
      setGeneration(null);
      if (!shouldShowJobError(generation, chapter.id)) return;
      setError(chapterJob.message || (chapterJob.errorCode ? JOB_FAILURE_HINT[chapterJob.errorCode] : '') || '重生成失败，请稍后重试');
      setErrorSource('regenerate');
    } else if (chapterJob.status === 'cancelled') {
      setGeneration(null);
    }
  }, [chapterJob, generation, chapter, hydrate]);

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
      setError(errorText(caught, '载入最新版本失败，请稍后重试'));
    }
  };

  const refreshSummary = async () => {
    if (!chapter) return;
    setSummaryRefreshing(true);
    try {
      const result = await api.refreshSummary(chapter.id);
      setChapter((prev) => (prev ? { ...prev, summary: result.summary, summaryStale: result.summaryStale } : prev));
    } catch (caught) {
      setError(errorText(caught, '摘要重算失败，请稍后重试'));
    } finally {
      setSummaryRefreshing(false);
    }
  };

  /**
   * 人工编辑摘要：与正文保存同一套乐观锁（带 updatedAt 基线）。
   * 成功后直接回填并清 stale —— 后端已把 summary_stale 置 0，无需再走后台重算轮询。
   */
  const saveSummary = async (next: string): Promise<boolean> => {
    if (!chapter) return false;
    try {
      const result = await api.updateSummary(chapter.id, next, chapter.updatedAt);
      setChapter((prev) => (prev
        ? { ...prev, summary: result.summary, summaryStale: result.summaryStale, updatedAt: result.updatedAt }
        : prev));
      setError('');
      return true;
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setConflict(caught.message);
        return false;
      }
      setError(errorText(caught, '摘要保存失败，请稍后重试'));
      return false;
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
      <div className="hidden shrink-0 lg:block">
        <ChapterTree book={book} currentId={chapter.id} regeneratingChapterId={generation?.chapterId ?? null} />
      </div>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b border-ink/8 bg-paper/80 px-5 py-2.5 backdrop-blur-sm">
          <Link
            to={`/app/books/${chapter.bookId}`}
            aria-label="返回书籍详情"
            className="rounded-lg p-1.5 text-ink-soft transition hover:bg-ink/5"
          >
            <ArrowLeft size={16} />
          </Link>
          <button
            onClick={() => setMobilePanel('chapters')}
            aria-label="打开章节列表"
            className="rounded-lg p-1.5 text-ink-soft transition hover:bg-ink/5 lg:hidden"
          >
            <ListTree size={16} />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-[14px] font-medium">{chapter.title}</h1>
            <p className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-faint">
              <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta(status).dot)} />
              第 {chapter.chapterIndex} 章 · {wordCount.toLocaleString('zh-CN')} 字
              {chapter.humanEdited ? ' · 已人工修订' : ''}
              {chapter.aiGenerated ? (
                <span title={`${chapter.aiLabelVersion ?? '未记录版本'}${chapter.aiModel ? ` · ${chapter.aiModel}` : ''}`}>
                  · AI {chapter.aiLabelVersion ?? ''}
                </span>
              ) : null}
            </p>
          </div>

          <span className="ml-auto text-[11.5px] text-ink-faint">
            {saving ? '保存中…' : dirty ? '未保存' : savedAt ? `已保存 ${savedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '已同步'}
          </span>
          {chapter.summaryStale ? (
            <span className="chip border-clay/25 bg-clay/[0.07] text-clay">记忆待更新</span>
          ) : null}
          {(() => {
            const badge = promptBadge(chapter);
            return badge ? (
              <span
                className="chip cursor-help border-ink/10 bg-white/70"
                title={badge.title}
              >
                {badge.label}
              </span>
            ) : null;
          })()}
          <button
            onClick={() => setMobilePanel('review')}
            aria-label="打开审稿面板"
            className="rounded-lg p-1.5 text-ink-soft transition hover:bg-ink/5 lg:hidden"
          >
            <MessageSquareText size={16} />
          </button>
          <StatusChip status={status} />
          <button
            onClick={() => setShowDiff(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 px-2.5 text-[12px] transition hover:border-teal-500/40"
          >
            <GitCompare size={13} /> 版本
          </button>
          <button
            onClick={() => setRejectOpen(true)}
            disabled={approving || Boolean(generation)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-clay/30 bg-white/70 px-2.5 text-[12px] text-clay transition hover:bg-clay/5 disabled:opacity-50"
          >
            <Undo2 size={13} /> 打回修改
          </button>
          <button
            onClick={() => void regenerate()}
            disabled={dirty || Boolean(conflict) || Boolean(generation)}
            title={
              dirty ? '请先保存或放弃当前修改，再重生成'
                : generation && !isCurrentChapterGenerating ? `第 ${generation.chapterIndex} 章正在重生成，请完成后重试`
                  : '重新生成本章，会覆盖当前正文'
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 px-2.5 text-[12px] transition hover:border-teal-500/40 disabled:opacity-50"
          >
            <RefreshCw size={13} className={isCurrentChapterGenerating ? 'animate-spin' : ''} />
            {isCurrentChapterGenerating ? '重生成中' : '重生成'}
          </button>
          {generation && !isCurrentChapterGenerating ? (
            <span className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-clay/[0.06] px-2.5 text-[11.5px] text-clay">
              <Loader2 size={12} className="animate-spin" /> 第 {generation.chapterIndex} 章重生成中
            </span>
          ) : null}
          {generation ? (
            <button
              onClick={() => setStopOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-brick/25 bg-brick/[0.06] px-2.5 text-[12px] text-brick transition hover:bg-brick/10"
            >
              <Square size={12} /> {isCurrentChapterGenerating ? '停止' : `第 ${generation.chapterIndex} 章 · 停止`}
            </button>
          ) : null}
          <button
            onClick={() => setApproveConfirmOpen(true)}
            disabled={approving}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-600 px-2.5 text-[12px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
          >
            {approving ? <RefreshCw size={13} className="animate-spin" /> : <Check size={13} />}
            {approving ? '批准中' : '通过本章'}
          </button>
        </header>

        {error ? (
          <div className="border-b border-brick/10 bg-brick/[0.025] px-4 py-3">
            <div className="flex items-start gap-3 rounded-xl border border-brick/20 bg-white/85 px-4 py-3 shadow-sm">
              <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-brick/10 text-brick">
                <AlertTriangle size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[13px] font-medium text-ink">
                    {errorSource === 'regenerate' ? '重生成未完成' : '操作未完成'}
                  </p>
                  <button
                    onClick={() => { setError(''); setErrorSource('general'); }}
                    className="rounded-md p-0.5 text-ink-faint hover:bg-ink/5"
                    aria-label="关闭错误提示"
                  >
                    <X size={14} />
                  </button>
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-brick">{error}</p>
                {errorSource === 'regenerate' ? (
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">
                    原正文已保留。可重试；若持续失败，通常是模型 Key/余额或蓝图生成问题。
                  </p>
                ) : null}
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {errorSource === 'regenerate' && !dirty && !generation ? (
                    <button
                      onClick={() => void regenerate()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-brick px-2.5 text-[11.5px] font-medium text-white transition hover:bg-brick/90"
                    >
                      <RefreshCw size={12} /> 重试生成
                    </button>
                  ) : null}
                  {errorSource === 'regenerate' ? (
                    <Link
                      to="/app/settings"
                      className="inline-flex h-7 items-center rounded-lg border border-ink/12 bg-white px-2.5 text-[11.5px] text-ink-soft hover:border-teal-500/40"
                    >
                      检查模型设置
                    </Link>
                  ) : null}
                  <button
                    onClick={() => { setError(''); setErrorSource('general'); }}
                    className="h-7 rounded-lg px-2 text-[11.5px] text-ink-faint hover:bg-ink/5"
                  >
                    关闭
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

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
                className="min-h-[62vh] w-full resize-none border-0 bg-transparent p-0 font-serif text-[16.5px] leading-[2.05] text-ink/90 outline-hidden placeholder:text-ink-faint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-500/35"
                placeholder="正文将在这里出现。你也可以直接开始写。"
              />
            </div>
            <p className="mt-4 text-center text-[11px] text-ink-faint">
              自动保存 · ⌘/Ctrl + S 立即保存 · 选中一段可局部重写
            </p>
          </div>
        </div>
      </section>

      <div className="hidden shrink-0 lg:block">
        <ReviewPanel
          chapter={chapter}
          summaryRefreshing={summaryRefreshing}
          onRefreshSummary={() => void refreshSummary()}
          onSaveSummary={saveSummary}
          onLocate={(text) => {
            const index = content.indexOf(text);
            if (index >= 0) {
              textareaRef.current?.focus();
              textareaRef.current?.setSelectionRange(index, index + text.length);
            }
          }}
        />
      </div>

      {mobilePanel === 'chapters' ? (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            className="absolute inset-0 bg-ink/30"
            aria-label="关闭章节列表"
            onClick={() => setMobilePanel(null)}
          />
          <div className="relative z-10 flex h-full w-[280px] max-w-[86vw] flex-col bg-paper shadow-lift">
            <div className="flex items-center justify-between border-b border-ink/8 px-4 py-3">
              <span className="text-[13px] font-medium">章节</span>
              <button
                onClick={() => setMobilePanel(null)}
                aria-label="关闭"
                className="rounded-lg p-1.5 text-ink-faint transition hover:bg-ink/5"
              >
                <X size={15} />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <ChapterTree
                book={book}
                currentId={chapter.id}
                regeneratingChapterId={generation?.chapterId ?? null}
                onNavigate={() => setMobilePanel(null)}
              />
            </div>
          </div>
        </div>
      ) : null}

      {mobilePanel === 'review' ? (
        <div className="fixed inset-0 z-50 flex justify-end lg:hidden">
          <button
            className="absolute inset-0 bg-ink/30"
            aria-label="关闭审稿面板"
            onClick={() => setMobilePanel(null)}
          />
          <div className="relative z-10 flex h-full w-[380px] max-w-[92vw] flex-col bg-white shadow-lift">
            <div className="flex items-center justify-between border-b border-ink/8 px-4 py-3">
              <span className="text-[13px] font-medium">审稿与指标</span>
              <button
                onClick={() => setMobilePanel(null)}
                aria-label="关闭"
                className="rounded-lg p-1.5 text-ink-faint transition hover:bg-ink/5"
              >
                <X size={15} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              <ReviewPanel
                chapter={chapter}
                summaryRefreshing={summaryRefreshing}
                onRefreshSummary={() => void refreshSummary()}
                onSaveSummary={saveSummary}
                onLocate={(text) => {
                  const index = content.indexOf(text);
                  if (index >= 0) {
                    setMobilePanel(null);
                    textareaRef.current?.focus();
                    textareaRef.current?.setSelectionRange(index, index + text.length);
                  }
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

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
      <ConfirmDialog
        open={approveConfirmOpen}
        title="通过本章？"
        description="通过后章节标记为「已通过」；如果后续发现问题，仍可在审稿面板打回修改。"
        confirmLabel="通过本章"
        busy={approving}
        onConfirm={() => {
          void approve().then((ok) => {
            if (ok) setApproveConfirmOpen(false);
          });
        }}
        onClose={() => {
          if (!approving) setApproveConfirmOpen(false);
        }}
      >
        {error ? (
          <p role="alert" className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
            {error}
          </p>
        ) : null}
      </ConfirmDialog>

      <Modal
        open={rejectOpen}
        onClose={() => {
          if (!rejecting) {
            setRejectOpen(false);
            setRejectError('');
          }
        }}
        title="打回修改"
        subtitle="章节会回到「待复审」，原因会显示在审稿面板"
        width="max-w-md"
      >
        <div className="space-y-3">
          <textarea
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value.slice(0, 300))}
            placeholder="可选：告诉下一轮具体要改什么，例如「第 3 段视角漂移，统一到主角视角」"
            className="h-28 w-full resize-none rounded-xl border border-ink/12 bg-white/80 p-3 text-[13px] leading-relaxed outline-hidden transition focus:border-clay/40"
          />
          <p className="text-right text-[11px] text-ink-faint">{rejectReason.length} / 300</p>
          {rejectError ? (
            <p className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{rejectError}</p>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setRejectOpen(false)}
              disabled={rejecting}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20 disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={() => void reject()}
              disabled={rejecting}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-clay px-4 text-[13px] font-medium text-white transition hover:bg-clay/90 disabled:opacity-50"
            >
              {rejecting ? <RefreshCw size={13} className="animate-spin" /> : <Undo2 size={13} />}
              {rejecting ? '打回中' : '确认打回'}
            </button>
          </div>
        </div>
      </Modal>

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

      <ConfirmDialog
        open={stopOpen}
        title="停止重生成"
        description="本次重生成会停止，正文保持原样，今天的额度会释放。"
        confirmLabel="停止"
        tone="danger"
        busy={stopBusy}
        onConfirm={() => void stopChapterJob()}
        onClose={() => setStopOpen(false)}
      />

      <QuotaExhaustedDialog
        open={quotaOpen}
        onClose={() => setQuotaOpen(false)}
        onUpgrade={() => {
          setQuotaOpen(false);
          setUpgradeOpen(true);
        }}
        plan={book?.quota.plan}
        used={book?.quota.generatedToday}
        limit={book?.quota.dailyLimit}
      />
      <UpgradeDialog
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        onUpgraded={async () => {
          setUpgradeOpen(false);
        }}
      />
    </div>
  );
}
