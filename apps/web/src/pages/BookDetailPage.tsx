import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, AlertTriangle, BarChart3, ChevronRight, Download, Loader2, Network, Pencil, RefreshCw, Sparkles, Square, Trash2, Users } from 'lucide-react';
import { ApiError, api, downloadBookExport } from '../lib/api';
import type { BookDetail, BookUsage, Canon, ChapterItem } from '../lib/types';
import { PLATFORM_LABEL, cn, formatNumber, formatWords, percent, statusMeta, timeAgo } from '../lib/format';
import { stylePresetLabel } from '../lib/stylePresets';
import { useAuth } from '../hooks/useAuth';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { PageError, PageLoading } from '../components/ui/PageState';
import { CanonPreview } from '../components/book/CanonPreview';
import { CastEditor } from '../components/book/CastEditor';
import { PoliciesPanel } from '../components/book/PoliciesPanel';
import { WritingProfilePanel } from '../components/book/WritingProfilePanel';
import { CommercialReviewPanel } from '../components/book/CommercialReviewPanel';
import { UpgradeDialog } from '../components/billing/UpgradeDialog';
import { QuotaExhaustedDialog } from '../components/billing/QuotaExhaustedDialog';
import { ProgressRing } from '../components/ui/ProgressRing';
import { StatusChip } from '../components/ui/StatusChip';
import { useJobStream } from '../hooks/useJobStream';

/** 蓝图来源徽标：让作者一眼看出是 AI 生成、演示、手动还是旧的占位任务 */
const BLUEPRINT_META: Record<string, { label: string; chip: string }> = {
  llm: { label: 'AI 蓝图', chip: 'border-teal-600/25 bg-teal-600/10 text-teal-700' },
  demo: { label: '演示蓝图', chip: 'border-clay/25 bg-clay/10 text-clay' },
  manual: { label: '手动蓝图', chip: 'border-ink/12 bg-paper text-ink-soft' },
  fallback: { label: '占位蓝图', chip: 'border-brick/25 bg-brick/10 text-brick' },
  unknown: { label: '蓝图未标记', chip: 'border-ink/12 bg-paper text-ink-faint' },
};

/** 失败码 → 可操作提示（比原始上游报文更适合给作者看） */
const FAILURE_HINTS: Record<string, string> = {
  llm_auth: 'API Key 无效或已过期：请到设置页重新绑定后再试。',
  llm_budget: '当前模型把输出预算用在了思考过程上，没有产出正文。系统会为 DeepSeek Flash 自动关闭思考模式；如果仍然失败，请在设置中改用非思考模型（如 deepseek-chat），或让管理员调高 LLM_MAX_OUTPUT_TOKENS。',
  llm_truncated: '模型输出被截断：建议换模型或提高输出上限后重试。',
  llm_blocked: '内容被模型安全策略拦截：请调整章节任务后重试。',
  llm_empty: '模型没有返回内容：可直接重试；若持续出现请更换模型。',
  blueprint_failed: '卷蓝图生成失败：可点「重新生成蓝图」重试，不必逐章手填。',
  blueprint_incomplete: '卷蓝图缺少章节：可点「重新生成蓝图」重试。',
};

function loadErrorMessage(caught: unknown): string {
  if (caught instanceof ApiError) {
    if (caught.status === 404) return '这本书不存在或已被删除';
    if (caught.status === 403) return '无权访问这本书';
    return caught.message;
  }
  return '网络异常，请稍后重试';
}

export default function BookDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { refresh } = useAuth();
  const [book, setBook] = useState<BookDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [jobId, setJobId] = useState<string | null>(null);
  const [volume, setVolume] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [canonOpen, setCanonOpen] = useState(false);
  const [canonDraft, setCanonDraft] = useState('');
  const [canonTab, setCanonTab] = useState<'fields' | 'json'>('fields');
  const [canonError, setCanonError] = useState('');
  const [savingCanon, setSavingCanon] = useState(false);
  const [volumeEdit, setVolumeEdit] = useState<{
    index: number; title: string; theme: string; cliffhanger: string; planText: string;
  } | null>(null);
  const [volumeError, setVolumeError] = useState('');
  const [savingVolume, setSavingVolume] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [actionError, setActionError] = useState('');
  const [deleteChapterTarget, setDeleteChapterTarget] = useState<ChapterItem | null>(null);
  const [deletingChapter, setDeletingChapter] = useState(false);
  const [chapterJobId, setChapterJobId] = useState<string | null>(null);
  const [regeneratingChapterId, setRegeneratingChapterId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'txt' | 'docx' | null>(null);
  const [exportConfirm, setExportConfirm] = useState<'txt' | 'docx' | null>(null);
  const [exportError, setExportError] = useState('');
  const [exportNotice, setExportNotice] = useState('');
  const [openVolumes, setOpenVolumes] = useState<Set<number>>(new Set());
  const [usage, setUsage] = useState<BookUsage | null>(null);
  const [blueprintBusy, setBlueprintBusy] = useState<number | null>(null);
  const [blueprintError, setBlueprintError] = useState('');
  const [blueprintErrorVolume, setBlueprintErrorVolume] = useState<number | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const job = useJobStream(jobId);
  const chapterJob = useJobStream(chapterJobId);

  useEffect(() => {
    if (!book) return;
    const first = book.chapters[0]?.volumeIndex ?? book.volumes[0]?.volumeIndex ?? 1;
    setOpenVolumes(new Set([first]));
  }, [book?.id]);

  // 成本是增强信息：失败时保持占位，不阻塞书籍主流程
  useEffect(() => {
    if (!id) return;
    let active = true;
    void api.bookUsage(id)
      .then((result) => {
        if (active) setUsage(result);
      })
      .catch(() => {
        /* 忽略：成本卡片显示占位 */
      });
    return () => {
      active = false;
    };
  }, [id]);

  const toggleVolume = (index: number) => {
    setOpenVolumes((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const load = useCallback(async () => {
    const detail = await api.book(id);
    setBook(detail);
    setError('');
    return detail;
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .catch((caught) => {
        if (!cancelled) setError(loadErrorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [load]);

  const retryLoad = () => {
    setLoading(true);
    setError('');
    void load()
      .catch((caught) => setError(loadErrorMessage(caught)))
      .finally(() => setLoading(false));
  };

  const removeBook = async () => {
    if (!book || deleteConfirm.trim() !== book.title) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await api.deleteBook(book.id);
      await refresh();
      navigate('/app', { replace: true });
    } catch (caught) {
      setDeleteError(caught instanceof ApiError ? caught.message : '删除失败，请稍后重试');
    } finally {
      setDeleting(false);
    }
  };

  const removeChapter = async () => {
    if (!deleteChapterTarget) return;
    setDeletingChapter(true);
    setActionError('');
    try {
      await api.deleteChapter(deleteChapterTarget.id);
      setDeleteChapterTarget(null);
      void load().catch((caught) => setError(loadErrorMessage(caught)));
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : '删除章节失败，请稍后重试');
    } finally {
      setDeletingChapter(false);
    }
  };

  const regenerateChapter = async (chapter: ChapterItem) => {
    if (chapterJobId) return;
    if (book?.quota.trialExpired) {
      setActionError('试用已结束，旧章节仍可阅读、改稿与导出，但不能继续生成');
      return;
    }
    // 额度用完统一走弹窗：行内提示容易被忽略，且旧文案把方案写死成“每天 1 章”
    if (!book?.quota.canGenerate) {
      setQuotaOpen(true);
      return;
    }
    setActionError('');
    setRegeneratingChapterId(chapter.id);
    try {
      const result = await api.regenerateChapter(chapter.id);
      setChapterJobId(result.jobId);
    } catch (caught) {
      setRegeneratingChapterId(null);
      if (caught instanceof ApiError && (caught.code === 'daily_limit' || caught.code === 'plan_required')) {
        setQuotaOpen(true);
        return;
      }
      setActionError(caught instanceof ApiError ? caught.message : '重生成失败，请稍后重试');
    }
  };

  const runExport = async (format: 'txt' | 'docx') => {
    if (!book) return;
    setExporting(format);
    setExportError('');
    setExportNotice('');
    try {
      await downloadBookExport(book.id, format, book.title);
      setExportNotice(`${format.toUpperCase()} 已开始下载`);
      void load().catch(() => undefined);
    } catch (caught) {
      setExportError(caught instanceof ApiError ? caught.message : '导出失败，请稍后重试');
    } finally {
      setExporting(null);
    }
  };

  const beginExport = (format: 'txt' | 'docx') => {
    if (!book || exporting) return;
    if (book.quota.plan === 'trial' && !book.quota.exportedAt) {
      setExportConfirm(format);
      return;
    }
    void runExport(format);
  };

  // 进入详情页就恢复运行中的任务，不再依赖 URL 上的 ?job=1
  useEffect(() => {
    let cancelled = false;
    api.jobs(id).then((jobs) => {
      if (cancelled) return;
      const active = jobs
        .filter((item) => (
          (item.status === 'running' || item.status === 'queued') && item.type !== 'canon'
        ))
        // 优先整卷任务：单章任务可能只是排队，不能拿它代表整卷进度
        .sort((a, b) => {
          const rank = (item: typeof a) => (item.status === 'running' ? 0 : 2)
            + (item.type === 'volume' ? 0 : 1);
          return rank(a) - rank(b);
        })[0];
      if (active) setJobId(active.id);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    if (!chapterJobId || !chapterJob) return;
    if (chapterJob.status === 'succeeded' || chapterJob.status === 'failed') {
      if (chapterJob.status === 'failed') {
        setActionError(chapterJob.message || '章节重生成失败，请稍后重试');
      }
      setChapterJobId(null);
      setRegeneratingChapterId(null);
      void load().catch((caught) => setError(loadErrorMessage(caught)));
    }
  }, [chapterJob, chapterJobId, load]);

  useEffect(() => {
    if (job?.status === 'succeeded' || job?.status === 'failed') {
      void load().catch((caught) => setError(loadErrorMessage(caught)));
    }
  }, [job?.status, load]);

  const grouped = useMemo(() => {
    const map = new Map<number, BookDetail['chapters']>();
    for (const chapter of book?.chapters ?? []) {
      const list = map.get(chapter.volumeIndex) ?? [];
      list.push(chapter);
      map.set(chapter.volumeIndex, list);
    }
    return map;
  }, [book]);

  const canonParsed = useMemo<Canon | null>(() => {
    try {
      return JSON.parse(canonDraft) as Canon;
    } catch {
      return null;
    }
  }, [canonDraft]);

  const patchCanon = (updater: (canon: Canon) => Canon) => {
    if (!canonParsed) return;
    setCanonDraft(JSON.stringify(updater(canonParsed), null, 2));
  };

  const start = async (target?: number) => {
    if (!book) return;
    if (!book.quota.canGenerate) {
      if (book.quota.trialExpired) {
        setActionError('试用已结束，仍可阅读、改稿与导出，但不能继续生成');
        return;
      }
      setQuotaOpen(true);
      return;
    }
    setActionError('');
    setBusy(true);
    setError('');
    try {
      if (book.quota.plan === 'trial') {
        // 免费版：每次只生成「下一章」，服务端按每日额度兜底
        const result = await api.generateNext(id);
        setJobId(result.jobId);
        setVolume(Math.ceil(result.chapterIndex / book.volumeSize));
      } else {
        const volumeIndex = target ?? volume;
        setVolume(volumeIndex);
        const result = await api.generate(id, volumeIndex);
        setJobId(result.jobId);
        if (result.truncated) {
          setError(`今日额度只剩 ${result.plannedChapters} 章，本次先生成这些；明天可继续。`);
        }
      }
      await load();
    } catch (caught) {
      if (caught instanceof ApiError && (caught.code === 'daily_limit' || caught.code === 'plan_required')) {
        setQuotaOpen(true);
      } else {
        setError(String((caught as Error).message));
      }
    } finally {
      setBusy(false);
    }
  };

  const openCanonEditor = () => {
    setCanonError('');
    setCanonTab('fields');
    setCanonDraft(JSON.stringify(book?.canon ?? {}, null, 2));
    setCanonOpen(true);
  };

  const saveCanon = async () => {
    if (!book) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(canonDraft) as Record<string, unknown>;
    } catch {
      setCanonError('JSON 格式不正确，请检查括号与引号');
      return;
    }
    setSavingCanon(true);
    setCanonError('');
    try {
      await api.updateCanon(book.id, parsed);
      await load();
      setCanonOpen(false);
    } catch (caught) {
      setCanonError(String((caught as Error).message));
    } finally {
      setSavingCanon(false);
    }
  };

  const openVolumeEditor = (volumeIndex: number) => {
    const volume = book?.volumes.find((item) => item.volumeIndex === volumeIndex);
    setVolumeError('');
    setVolumeEdit({
      index: volumeIndex,
      title: volume?.title ?? `第 ${volumeIndex} 卷`,
      theme: volume?.theme ?? '',
      cliffhanger: volume?.cliffhanger ?? '',
      planText: JSON.stringify(volume?.chapterPlan ?? {}, null, 2),
    });
  };

  const saveVolume = async () => {
    if (!book || !volumeEdit) return;
    let plan: Record<string, string>;
    try {
      plan = JSON.parse(volumeEdit.planText) as Record<string, string>;
    } catch {
      setVolumeError('蓝图 JSON 格式不正确');
      return;
    }
    setSavingVolume(true);
    setVolumeError('');
    try {
      await api.updateVolumePlan(book.id, volumeEdit.index, {
        title: volumeEdit.title,
        theme: volumeEdit.theme,
        cliffhanger: volumeEdit.cliffhanger,
        chapterPlan: plan,
      });
      await load();
      setVolumeEdit(null);
    } catch (caught) {
      setVolumeError(String((caught as Error).message));
    } finally {
      setSavingVolume(false);
    }
  };

  /** 用当前设定卡重新生成整卷的章节分工（仅本卷尚无章节时可用）。 */
  const regenerateBlueprint = async (volumeIndex: number) => {
    if (!book || blueprintBusy) return;
    setBlueprintBusy(volumeIndex);
    setBlueprintError('');
    setBlueprintErrorVolume(null);
    try {
      await api.regenerateBlueprint(book.id, volumeIndex);
      await load();
    } catch (caught) {
      setBlueprintError(caught instanceof Error ? caught.message : '蓝图生成失败，请稍后重试');
      setBlueprintErrorVolume(volumeIndex);
    } finally {
      setBlueprintBusy(null);
    }
  };

  /** 停止当前生成：已生成章节保留，未开始的章节释放额度。 */
  const stopGeneration = async () => {
    const targetJobId = job?.id ?? jobId;
    if (!targetJobId) {
      setStopOpen(false);
      return;
    }
    setStopBusy(true);
    try {
      await api.cancelJob(targetJobId);
      setStopOpen(false);
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : '取消失败，请稍后重试');
    } finally {
      setStopBusy(false);
    }
  };

  if (!book) {
    if (loading) return <PageLoading label="正在打开书籍" />;
    return (
      <PageError
        title="无法打开这本书"
        message={error || '加载失败，请稍后重试'}
        onRetry={retryLoad}
        backTo="/app"
        backLabel="返回书架"
      />
    );
  }

  const done = percent(book.progress.chapters, book.totalChapters);
  const totalVolumes = Math.ceil(book.totalChapters / book.volumeSize);
  const jobRunning = job?.status === 'running' || job?.status === 'queued';
  const quota = book.quota;
  const isTrial = quota.plan === 'trial';
  const generateDisabled = busy || jobRunning;
  const generateLabel = quota.trialExpired
    ? '试用已结束'
    : jobRunning
      ? '生成中'
      : !quota.canGenerate
        ? '今日额度已用完'
        : isTrial
          ? '生成下一章'
          : '生成本卷';

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <Link to="/app" className="inline-flex items-center gap-1.5 text-[13px] text-ink-soft transition hover:text-ink">
        <ArrowLeft size={14} /> 书架
      </Link>

      <header className="mt-5 flex flex-wrap items-start justify-between gap-5">
        <div className="flex items-start gap-5">
          <div className="relative hidden h-[118px] w-[88px] shrink-0 overflow-hidden rounded-xl bg-linear-to-br from-teal-600 via-teal-500 to-teal-400 p-3 text-paper shadow-paper sm:block">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_0%,rgba(255,255,255,0.3),transparent_60%)]" />
            <p className="relative line-clamp-4 break-all font-serif text-[11.5px] leading-[1.55]">
              {book.title}
            </p>
            <p className="absolute bottom-2.5 left-3 right-2 truncate text-[9px] text-paper/70">{book.genre}</p>
          </div>
          <div>
            <h1 className="font-serif text-[28px] leading-tight tracking-tight">{book.title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-faint">
              <span className="chip border-ink/10 bg-white/70">{book.genre}</span>
              <span className="chip border-ink/10 bg-white/70">{PLATFORM_LABEL[book.platform]}</span>
              {book.writingProfile ? null : (
                <span className="chip border-ink/10 bg-white/70">文风 · {stylePresetLabel(book.stylePreset)}</span>
              )}
              <span className="chip border-teal-600/25 bg-teal-600/[0.06] text-teal-700">AI 辅助生成</span>
              <span>{book.totalChapters} 章计划 · {totalVolumes} 卷 · 每章约 {book.wordsPerChapter} 字</span>
              <span>· {timeAgo(book.updatedAt)}更新</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PoliciesPanel
            book={book}
            onSaved={(policies) => setBook((prev) => (prev ? { ...prev, policies } : prev))}
          />
          <WritingProfilePanel
            book={book}
            onSaved={(writingProfile, writingProfileSource) => setBook((prev) => (prev ? {
              ...prev,
              writingProfile,
              writingProfileVersion: writingProfile.profileVersion,
              writingProfileHash: null,
              writingProfileSource,
            } : prev))}
          />
          <Link to={`/app/books/${id}/metrics`} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink hover:border-teal-500/40">
            <BarChart3 size={14} /> 质量看板
          </Link>
          <Link to={`/app/books/${id}/story`} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink hover:border-teal-500/40">
            <Network size={14} /> 故事进度
          </Link>
          <button
            onClick={() => beginExport('txt')}
            disabled={Boolean(exporting)}
            title={book.aiDisclosure?.explicit ?? '导出文件包含 AI 生成声明'}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink transition hover:border-teal-500/40 disabled:opacity-50"
          >
            {exporting === 'txt' ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} TXT
          </button>
          <button
            onClick={() => beginExport('docx')}
            disabled={Boolean(exporting)}
            title={book.aiDisclosure?.explicit ?? 'DOCX 含封面、目录、页码与 AI 标识'}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink transition hover:border-teal-500/40 disabled:opacity-50"
          >
            {exporting === 'docx' ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} DOCX
          </button>
          {jobRunning ? (
            <button
              onClick={() => setStopOpen(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-brick/25 bg-brick/[0.06] px-3 text-[13px] text-brick transition hover:bg-brick/10"
              title="停止当前生成，已生成的章节会保留"
            >
              <Square size={13} /> 停止生成
            </button>
          ) : (
            <div className="flex items-center gap-1 rounded-xl border border-ink/12 bg-white/70 p-1">
              {isTrial ? null : (
                <select
                  className="h-7 rounded-lg bg-transparent px-2 text-[12.5px] outline-hidden"
                  value={volume}
                  onChange={(event) => setVolume(Number(event.target.value))}
                >
                  {Array.from({ length: totalVolumes }, (_, index) => (
                    <option key={index} value={index + 1}>第 {index + 1} 卷</option>
                  ))}
                </select>
              )}
              <button
                onClick={() => void start()}
                disabled={generateDisabled}
                title={quota.trialExpired
                  ? '试用已结束，仍可阅读、改稿与导出'
                  : !quota.canGenerate
                    ? '今日生成额度已用完，或当前方案不允许继续生成'
                    : '按当前卷生成正文'}
                className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-teal-600 px-2.5 text-[12.5px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
              >
                <Sparkles size={13} />
                {generateLabel}
              </button>
            </div>
          )}
        </div>
      </header>

      {exportNotice ? (
        <p className="mt-4 rounded-xl border border-moss/20 bg-moss/5 px-4 py-2 text-[12.5px] text-moss">{exportNotice}</p>
      ) : null}
      {exportError ? (
        <p className="mt-4 rounded-xl border border-brick/20 bg-brick/5 px-4 py-2 text-[12.5px] text-brick">{exportError}</p>
      ) : null}
      {actionError ? (
        <p className="mt-4 rounded-xl border border-brick/20 bg-brick/5 px-4 py-2 text-[12.5px] text-brick">{actionError}</p>
      ) : null}
      {blueprintError ? (
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-brick/20 bg-white/85 px-4 py-3 shadow-sm">
          <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-brick/10 text-brick">
            <AlertTriangle size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-ink">蓝图生成失败</p>
            <p className="mt-1 text-[12px] leading-relaxed text-brick">{blueprintError}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-faint">
              蓝图生成通常需要 20–60 秒；已有计划会继续复用。重试会复用同一卷正在执行的生成任务。
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {blueprintErrorVolume ? (
                <button
                  onClick={() => void regenerateBlueprint(blueprintErrorVolume)}
                  disabled={Boolean(blueprintBusy)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-brick px-2.5 text-[11.5px] font-medium text-white hover:bg-brick/90 disabled:opacity-50"
                >
                  {blueprintBusy === blueprintErrorVolume
                    ? <Loader2 size={12} className="animate-spin" />
                    : <RefreshCw size={12} />}
                  重试当前卷
                </button>
              ) : null}
              <Link to="/app/settings" className="inline-flex h-7 items-center rounded-lg border border-ink/12 bg-white px-2.5 text-[11.5px] text-ink-soft hover:border-teal-500/40">
                检查模型设置
              </Link>
              <button
                onClick={() => { setBlueprintError(''); setBlueprintErrorVolume(null); }}
                className="h-7 rounded-lg px-2 text-[11.5px] text-ink-faint hover:bg-ink/5"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {quota.trialExpired ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-clay/25 bg-clay/[0.06] px-4 py-2.5 text-[12.5px] text-clay">
          <span>免费试用已结束：已有书籍仍可阅读、手动改稿、查看审稿报告与导出 TXT/DOCX；继续生成请升级方案。</span>
          <button
            onClick={() => setUpgradeOpen(true)}
            className="inline-flex h-7 items-center rounded-lg bg-clay px-2.5 text-[12px] font-medium text-white transition hover:bg-clay/90"
          >
            升级方案
          </button>
        </div>
      ) : isTrial ? (
        <p className="mt-4 rounded-xl border border-teal-600/20 bg-teal-600/[0.05] px-4 py-2.5 text-[12.5px] text-teal-700">
          免费试用剩余 {quota.trialDaysLeft ?? 0} 天 · 今日还可生成 {quota.remainingToday ?? 0} 章（每天 1 章，逐章生成）
          {quota.exportedAt ? ' · 已导出，重生成额度已关闭' : ' · 首次导出前每章可重生成 1 次（计入今日额度）'}
        </p>
      ) : quota.dailyLimit !== null ? (
        <p className="mt-4 rounded-xl border border-ink/10 bg-white/60 px-4 py-2.5 text-[12.5px] text-ink-soft">
          今日已生成 {quota.generatedToday} / {quota.dailyLimit} 章
          {quota.remainingToday === 0 ? ' · 今日额度已用完，明天继续' : ` · 今日还可生成 ${quota.remainingToday} 章`}
        </p>
      ) : null}

      {error ? <p className="mt-4 rounded-xl border border-brick/20 bg-brick/5 px-4 py-2.5 text-[12.5px] text-brick">{error}</p> : null}

      <div className="mt-6">
        <CommercialReviewPanel bookId={id} />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_300px]">
        <div className="space-y-5">
          {job ? (
            <div className="surface p-4">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium">
                  第 {job.volumeIndex} 卷
                  {job.type === 'chapter' && job.chapterIndex ? ` · 第 ${job.chapterIndex} 章` : ''}
                  {' · '}{job.stage}
                </span>
                <span className="text-ink-faint">
                  {job.completed} / {job.total || '—'} 章
                  {job.type === 'chapter' ? '（单章）' : ''}
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-ink/6">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-500',
                    job.status === 'failed' ? 'bg-brick'
                      : job.status === 'queued' ? 'animate-pulse bg-teal-400/70'
                        : 'bg-teal-500',
                  )}
                  style={{
                    width: job.status === 'queued' && job.completed === 0
                      ? '18%'
                      : `${job.total ? (job.completed / job.total) * 100 : 4}%`,
                  }}
                />
              </div>
              {job.error ? <p className="mt-2 text-[11.5px] text-brick">{job.error}</p> : null}
              {job.failures?.length && FAILURE_HINTS[job.failures[0].code ?? ''] ? (
                <p className="mt-2 rounded-lg border border-clay/20 bg-clay/[0.06] px-3 py-2 text-[11.5px] leading-relaxed text-clay">
                  {FAILURE_HINTS[job.failures[0].code ?? '']}
                  {job.failures[0].code === 'llm_budget' || job.failures[0].code === 'llm_truncated' ? (
                    <Link to="/app/settings" className="ml-2 whitespace-nowrap font-medium underline">
                      去模型设置
                    </Link>
                  ) : null}
                </p>
              ) : null}
              {job.failures?.length ? (
                <div className="mt-2 max-h-28 space-y-1 overflow-auto border-t border-ink/8 pt-2">
                  {job.failures.slice().reverse().map((failure, index) => (
                    <p key={`${failure.at}-${index}`} className="text-[11.5px] leading-relaxed text-brick/90">
                      {failure.chapterIndex ? `第 ${failure.chapterIndex} 章` : '任务'} · {failure.message}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {Array.from({ length: totalVolumes }, (_, i) => i + 1).map((volumeIndex) => {
            const chapters = grouped.get(volumeIndex) ?? [];
            const generated = chapters.length;
            const volumeMeta = book.volumes.find((item) => item.volumeIndex === volumeIndex);
            const isOpen = openVolumes.has(volumeIndex);
            return (
              <section key={volumeIndex} className="overflow-hidden rounded-2xl border border-ink/8 bg-white/65">
                <div className="flex items-center gap-3 border-b border-ink/8 px-5 py-3">
                  <button
                    onClick={() => toggleVolume(volumeIndex)}
                    aria-expanded={isOpen}
                    aria-label={isOpen ? `收起第 ${volumeIndex} 卷` : `展开第 ${volumeIndex} 卷`}
                    className="rounded-md p-1 text-ink-faint transition hover:bg-ink/5 hover:text-ink"
                  >
                    <ChevronRight size={14} className={isOpen ? 'rotate-90 transition' : 'transition'} />
                  </button>
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-teal-600/8 text-[12px] font-medium text-teal-700">
                    {volumeIndex}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="text-[13.5px] font-medium">第 {volumeIndex} 卷</p>
                      {volumeMeta ? (
                        <span className={cn(
                          'chip border text-[10px]',
                          (BLUEPRINT_META[volumeMeta.blueprintSource ?? 'unknown'] ?? BLUEPRINT_META.unknown).chip,
                        )}
                        >
                          {(BLUEPRINT_META[volumeMeta.blueprintSource ?? 'unknown'] ?? BLUEPRINT_META.unknown).label}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-ink-faint">
                      {generated} / {book.volumeSize} 章已生成
                      {generated === book.volumeSize ? ' · 本卷已完成' : ''}
                    </p>
                  </div>
                  {generated === 0 ? (
                    <button
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-clay/30 bg-clay/[0.06] px-2.5 text-[12px] text-clay transition hover:bg-clay/10 disabled:opacity-40"
                      disabled={Boolean(blueprintBusy) || generateDisabled}
                      onClick={() => void regenerateBlueprint(volumeIndex)}
                      title={volumeMeta
                        ? '用当前设定卡重新生成这一卷的章节分工'
                        : '用当前设定卡生成本卷的章节分工，不必逐章手填'}
                    >
                      {blueprintBusy === volumeIndex
                        ? <Loader2 size={12} className="animate-spin" />
                        : <RefreshCw size={12} />}
                      {volumeMeta ? '重新生成蓝图' : '生成蓝图'}
                    </button>
                  ) : null}
                  <button
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-ink/12 bg-white/70 px-2.5 text-[12px] text-ink-soft transition hover:border-teal-500/40"
                    onClick={() => openVolumeEditor(volumeIndex)}
                    title={volumeMeta ? '编辑本卷蓝图' : '先生成空蓝图，再补充章节分工'}
                  >
                    <Pencil size={12} /> {volumeMeta ? '编辑蓝图' : '创建蓝图'}
                  </button>
                  {!isTrial && generated < book.volumeSize ? (
                    <button
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-teal-600/25 px-2.5 text-[12px] text-teal-700 transition hover:bg-teal-600/5 disabled:opacity-40"
                      disabled={generateDisabled}
                      onClick={() => void start(volumeIndex)}
                    >
                      生成本卷
                    </button>
                  ) : null}
                </div>

                {!isOpen ? (
                  <p className="px-5 py-3 text-[11.5px] text-ink-faint">
                    {generated} / {book.volumeSize} 章已生成，点击卷头展开
                  </p>
                ) : chapters.length === 0 ? (
                  <div className="px-5 py-6">
                    {volumeMeta?.blueprintError ? (
                      <p className="mb-2 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
                        上次蓝图生成失败：{volumeMeta.blueprintError}
                      </p>
                    ) : null}
                    <p className="text-[12.5px] text-ink-faint">
                      尚未生成。直接「生成本卷」会先生成蓝图再写正文；也可以点「生成蓝图」单独补蓝图，不必逐章手填。
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-ink/6">
                    {chapters.map((chapter) => (
                      <li key={chapter.id} className="group flex items-center gap-1 px-2 transition hover:bg-paper-warm/60">
                        <Link
                          to={`/app/chapters/${chapter.id}`}
                          className="flex min-w-0 flex-1 items-center gap-3 px-3 py-3"
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta(chapter.status).dot)} />
                          <span className="w-8 text-[11.5px] tabular-nums text-ink-faint">{chapter.chapterIndex}</span>
                          <span className="min-w-0 flex-1 truncate text-[13px]">{chapter.title}</span>
                          <span className="hidden text-[11.5px] text-ink-faint sm:block">{formatWords(chapter.wordCount)} 字</span>
                          <span className="hidden w-14 text-right text-[11.5px] text-ink-faint md:block">
                            {chapter.rounds > 1 ? `${chapter.rounds} 轮` : '一次过'}
                          </span>
                          {chapter.aiGenerated ? (
                            <span
                              className="chip border-ink/10 bg-paper text-[10px] text-ink-faint"
                              title={`AI 标识 ${chapter.aiLabelVersion ?? '未记录'}${chapter.aiModel ? ` · ${chapter.aiModel}` : ''}`}
                            >
                              AI
                            </span>
                          ) : null}
                          <StatusChip status={chapter.status} />
                          <ChevronRight size={14} className="text-ink-faint transition group-hover:translate-x-0.5 group-hover:text-teal-700" />
                        </Link>
                        <div className="flex shrink-0 items-center gap-1 pr-2 opacity-100 transition focus-within:opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                          <button
                            onClick={() => void regenerateChapter(chapter)}
                            disabled={Boolean(chapterJobId) || jobRunning}
                            title="重新生成本章，会覆盖正文并追加版本"
                            aria-label={`重新生成第 ${chapter.chapterIndex} 章`}
                            className="rounded-lg p-1.5 text-ink-faint transition hover:bg-ink/5 hover:text-teal-700 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {regeneratingChapterId === chapter.id
                              ? <Loader2 size={13} className="animate-spin" />
                              : <RefreshCw size={13} />}
                          </button>
                          <button
                            onClick={() => {
                              setDeleteChapterTarget(chapter);
                              setActionError('');
                            }}
                            disabled={deletingChapter}
                            title="删除本章"
                            aria-label={`删除第 ${chapter.chapterIndex} 章`}
                            className="rounded-lg p-1.5 text-ink-faint transition hover:bg-brick/5 hover:text-brick disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>

        <aside className="space-y-4">
          <div className="surface p-5">
            <div className="flex items-center gap-4">
              <div className="relative grid place-items-center">
                <ProgressRing value={done} size={64} stroke={5} />
                <span className="absolute text-[12px] font-medium text-teal-700">{done}%</span>
              </div>
              <div>
                <p className="text-[12.5px] text-ink-faint">全书进度</p>
                <p className="mt-1 text-[15px]">{book.progress.chapters} / {book.totalChapters} 章</p>
                <p className="mt-0.5 text-[11.5px] text-ink-faint">{formatWords(book.progress.words)} 字</p>
              </div>
            </div>
            {book.progress.needsReview > 0 ? (
              <Link to={`/app/chapters/${book.chapters.find((c) => c.status === 'needs_review')?.id ?? ''}`}
                className="mt-4 flex items-center justify-between rounded-lg border border-clay/25 bg-clay/[0.06] px-3 py-2 text-[12px] text-clay">
                {book.progress.needsReview} 章待复审
                <ChevronRight size={13} />
              </Link>
            ) : null}
          </div>

          <div className="surface p-5">
            <p className="label">Token 用量</p>
            <p className="mt-2 text-[18px] font-medium tabular-nums">
              {formatNumber(usage?.totals.promptTokens ?? 0)}
              <span className="mx-1 text-[11px] font-normal text-ink-faint">输入</span>
              <span className="text-ink-faint">/</span>
              {formatNumber(usage?.totals.completionTokens ?? 0)}
              <span className="ml-1 text-[11px] font-normal text-ink-faint">输出</span>
            </p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-faint">
              {formatNumber(usage?.totals.calls ?? 0)} 次调用 · 单位 token
            </p>
            {usage && usage.totals.legacyCalls > 0 ? (
              <p className="mt-2 text-[11px] text-ink-faint">{usage.totals.legacyCalls} 次历史调用无 token 数据。</p>
            ) : null}
          </div>

          <div className="surface p-5">
            <p className="label">设定卡</p>            <p className="mt-2.5 line-clamp-3 text-[12.5px] leading-relaxed text-ink-soft">
              {book.canon?.main_line?.overall_goal ?? book.topic}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <span className="chip border-ink/10 bg-paper text-ink-soft">
                {(book.canon?.protagonist_team ?? []).length} 位角色
              </span>
              <span className="chip border-ink/10 bg-paper text-ink-soft">
                {(book.canon?.invariant_rules ?? []).length} 条铁律
              </span>
            </div>
            <button
              onClick={openCanonEditor}
              className="mt-4 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 text-[12px] text-ink-soft transition hover:border-teal-500/40"
            >
              <Pencil size={12} /> 编辑设定卡
            </button>
          </div>

          <div className="surface p-5">
            <p className="label">记忆总览</p>
            <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-soft">
              逐章查看摘要与「待更新」状态。摘要会注入后续 3 章的提示词，发现某章漂了可直接跳去修正。
            </p>
            {book.progress.chapters > 0 ? (
              <Link
                to={`/app/books/${book.id}/memory`}
                className="mt-4 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 text-[12px] text-ink-soft transition hover:border-teal-500/40"
              >
                查看全书摘要 <ChevronRight size={13} />
              </Link>
            ) : (
              <p className="mt-3 text-[11.5px] text-ink-faint">还没有章节；生成第一章后这里会汇总全书记忆。</p>
            )}
          </div>

          <div className="rounded-2xl border border-teal-600/20 bg-teal-600/[0.04] p-5">
            <p className="text-[12.5px] font-medium text-teal-800">触发提示</p>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
              一次触发只生成一卷。已存在的章节会自动跳过，可以放心重复触发。
            </p>
          </div>

          <div className="rounded-2xl border border-brick/20 bg-brick/[0.03] p-5">
            <p className="text-[12.5px] font-medium text-brick">危险操作</p>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
              删除后书籍、章节、版本与任务记录不可恢复，并立即释放方案额度。
            </p>
            <button
              onClick={() => {
                setDeleteOpen(true);
                setDeleteConfirm('');
                setDeleteError('');
              }}
              className="mt-4 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-brick/30 bg-white/70 text-[12px] text-brick transition hover:bg-brick/5"
            >
              <Trash2 size={12} /> 删除这本书
            </button>
          </div>
        </aside>
      </div>

      <Modal
        open={canonOpen}
        onClose={() => setCanonOpen(false)}
        title="编辑设定卡"
        subtitle="只影响后续生成，不会改写已生成的章节"
        width="max-w-3xl"
      >
        <div className="space-y-3">
          <div className="flex gap-1 rounded-lg bg-ink/[0.04] p-1">
            {[
              { id: 'fields' as const, label: '常用字段' },
              { id: 'json' as const, label: 'JSON 高级' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setCanonTab(tab.id)}
                className={
                  canonTab === tab.id
                    ? 'rounded-md bg-white px-3 py-1.5 text-[12px] font-medium text-teal-700 shadow-xs'
                    : 'rounded-md px-3 py-1.5 text-[12px] text-ink-faint transition hover:text-ink'
                }
              >
                {tab.label}
              </button>
            ))}
          </div>

          {canonTab === 'fields' ? (
            canonParsed ? (
              <div className="space-y-4">
                <div className="max-h-[34vh] overflow-auto pr-1">
                  <CanonPreview canon={canonParsed} />
                </div>
                <div>
                  <div className="flex items-center gap-1.5 text-[12px] text-ink-soft">
                    <Users size={13} className="text-teal-700" />
                    主角团（可改名、改设定、增删与调序）
                  </div>
                  <div className="mt-2">
                    <CastEditor
                      value={canonParsed.protagonist_team ?? []}
                      onChange={(next) => patchCanon((canon) => ({ ...canon, protagonist_team: next }))}
                      disabled={savingCanon}
                    />
                  </div>
                </div>
                <label className="block text-[12px] text-ink-soft">
                  主线目标
                  <textarea
                    value={canonParsed.main_line?.overall_goal ?? ''}
                    onChange={(event) => patchCanon((canon) => ({
                      ...canon,
                      main_line: { ...(canon.main_line ?? {}), overall_goal: event.target.value },
                    }))}
                    className="mt-1.5 h-20 w-full resize-none rounded-xl border border-ink/12 bg-white/80 p-3 text-[12.5px] leading-relaxed outline-hidden transition focus:border-teal-500/50"
                  />
                </label>
                <label className="block text-[12px] text-ink-soft">
                  铁律（每行一条）
                  <textarea
                    value={(canonParsed.invariant_rules ?? []).join('\n')}
                    onChange={(event) => patchCanon((canon) => ({
                      ...canon,
                      invariant_rules: event.target.value.split('\n').map((line) => line.trim()).filter(Boolean),
                    }))}
                    className="mt-1.5 h-24 w-full resize-none rounded-xl border border-ink/12 bg-white/80 p-3 text-[12.5px] leading-relaxed outline-hidden transition focus:border-teal-500/50"
                  />
                </label>
                <p className="text-[11.5px] leading-relaxed text-ink-faint">
                  世界观与反派等完整结构可在「JSON 高级」中编辑；保存后只影响后续生成。
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-clay/25 bg-clay/[0.06] px-3 py-3 text-[12.5px] text-clay">
                当前 JSON 格式不正确，无法使用常用字段编辑。请切换到「JSON 高级」修复后再回来。
              </div>
            )
          ) : (
            <>
              <p className="text-[12px] leading-relaxed text-ink-faint">
                JSON 文本。铁律写在 invariant_rules 数组里，每条一句，越具体越容易被后续章节遵守。
              </p>
              <textarea
                value={canonDraft}
                onChange={(event) => setCanonDraft(event.target.value)}
                spellCheck={false}
                className="h-[46vh] w-full resize-none rounded-xl border border-ink/12 bg-white/80 p-4 font-mono text-[12px] leading-[1.65] outline-hidden transition focus:border-teal-500/50"
              />
            </>
          )}
          {canonError ? (
            <p className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{canonError}</p>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setCanonOpen(false)}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20"
            >
              取消
            </button>
            <button
              onClick={() => void saveCanon()}
              disabled={savingCanon}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
            >
              {savingCanon ? <Loader2 size={13} className="animate-spin" /> : null}
              {savingCanon ? '保存中' : '保存设定卡'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(volumeEdit)}
        onClose={() => setVolumeEdit(null)}
        title={volumeEdit ? `第 ${volumeEdit.index} 卷 · 编辑蓝图` : '编辑蓝图'}
        subtitle="蓝图由 AI 生成，可在此调整；生成失败时点「重新生成蓝图」，不必逐章手填"
        width="max-w-3xl"
      >
        {volumeEdit ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft">卷标题</label>
                <input
                  value={volumeEdit.title}
                  onChange={(event) => setVolumeEdit({ ...volumeEdit, title: event.target.value })}
                  className="field"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft">本卷主题</label>
                <input
                  value={volumeEdit.theme}
                  onChange={(event) => setVolumeEdit({ ...volumeEdit, theme: event.target.value })}
                  className="field"
                />
              </div>
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] text-ink-soft">卷末钩子</label>
              <input
                value={volumeEdit.cliffhanger}
                onChange={(event) => setVolumeEdit({ ...volumeEdit, cliffhanger: event.target.value })}
                className="field"
                placeholder="留在卷末的悬念，留空则沿用原设定"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] text-ink-soft">章节分工 JSON（章号 → 任务）</label>
              <textarea
                value={volumeEdit.planText}
                onChange={(event) => setVolumeEdit({ ...volumeEdit, planText: event.target.value })}
                spellCheck={false}
                className="h-[38vh] w-full resize-none rounded-xl border border-ink/12 bg-white/80 p-4 font-mono text-[12px] leading-[1.65] outline-hidden transition focus:border-teal-500/50"
              />
            </div>
            {volumeError ? (
              <p className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{volumeError}</p>
            ) : null}
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setVolumeEdit(null)}
                className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20"
              >
                取消
              </button>
              <button
                onClick={() => void saveVolume()}
                disabled={savingVolume}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
              >
                {savingVolume ? <Loader2 size={13} className="animate-spin" /> : null}
                {savingVolume ? '保存中' : '保存蓝图'}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(deleteChapterTarget)}
        onClose={() => {
          if (!deletingChapter) setDeleteChapterTarget(null);
        }}
        title={deleteChapterTarget ? `删除第 ${deleteChapterTarget.chapterIndex} 章` : '删除章节'}
        subtitle="正文与版本链会一起删除"
        width="max-w-md"
      >
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-ink-soft">
            删除后该章正文与全部历史版本不可恢复。之后重跑整卷只会补这一章，不会影响其他章节。
          </p>
          {actionError ? (
            <p className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{actionError}</p>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setDeleteChapterTarget(null)}
              disabled={deletingChapter}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20 disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={() => void removeChapter()}
              disabled={deletingChapter}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-brick px-4 text-[13px] font-medium text-white transition hover:bg-brick/90 disabled:opacity-50"
            >
              {deletingChapter ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              {deletingChapter ? '删除中' : '确认删除'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(exportConfirm)}
        onClose={() => setExportConfirm(null)}
        title="导出前确认"
        subtitle="免费版首次导出会关闭重生成额度"
        width="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-[13px] leading-relaxed text-ink-soft">
            导出后，免费版每章 1 次的重生成额度会立即关闭；TXT 与 DOCX 都会触发该规则。
            已生成的章节仍可阅读、改稿、回滚与再次导出。
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setExportConfirm(null)}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20"
            >
              取消
            </button>
            <button
              onClick={() => {
                const format = exportConfirm;
                setExportConfirm(null);
                if (format) void runExport(format);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500"
            >
              <Download size={13} /> 确认导出 {exportConfirm?.toUpperCase()}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={deleteOpen}
        onClose={() => {
          if (!deleting) setDeleteOpen(false);
        }}
        title={`删除《${book.title}》`}
        subtitle="此操作不可撤销"
        width="max-w-md"
      >
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-ink-soft">
            删除后书籍、章节、版本与任务记录都会消失，并立即释放方案额度。请输入书名
            <span className="mx-1 font-medium text-ink">{book.title}</span>
            确认。
          </p>
          <input
            value={deleteConfirm}
            onChange={(event) => setDeleteConfirm(event.target.value)}
            placeholder={book.title}
            autoFocus
            className="h-10 w-full rounded-xl border border-ink/12 bg-white/80 px-3 text-[13px] outline-hidden transition focus:border-brick/40"
          />
          {deleteError ? (
            <p className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{deleteError}</p>
          ) : null}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              onClick={() => setDeleteOpen(false)}
              disabled={deleting}
              className="inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-ink/20 disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={() => void removeBook()}
              disabled={deleting || deleteConfirm.trim() !== book.title}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-brick px-4 text-[13px] font-medium text-white transition hover:bg-brick/90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              {deleting ? '删除中' : '确认删除'}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={stopOpen}
        title="停止生成"
        description="已生成的章节会保留；尚未开始的章节会释放今日额度。停止后可以随时重新触发。"
        confirmLabel="停止生成"
        tone="danger"
        busy={stopBusy}
        onConfirm={() => void stopGeneration()}
        onClose={() => setStopOpen(false)}
      />

      <QuotaExhaustedDialog
        open={quotaOpen}
        onClose={() => setQuotaOpen(false)}
        onUpgrade={() => {
          setQuotaOpen(false);
          setUpgradeOpen(true);
        }}
        plan={book.quota.plan}
        used={book.quota.generatedToday}
        limit={book.quota.dailyLimit}
      />

      <UpgradeDialog
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        onUpgraded={async () => {
          await load();
        }}
      />
    </div>
  );
}
