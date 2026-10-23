import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, BarChart3, ChevronRight, Download, Loader2, Sparkles } from 'lucide-react';
import { api, exportUrl } from '../lib/api';
import type { BookDetail, Job } from '../lib/types';
import { PLATFORM_LABEL, cn, formatWords, percent, statusMeta, timeAgo } from '../lib/format';
import { ProgressRing } from '../components/ui/ProgressRing';
import { StatusChip } from '../components/ui/StatusChip';
import { useJobStream } from '../hooks/useJobStream';

export default function BookDetailPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const [book, setBook] = useState<BookDetail | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [volume, setVolume] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const job = useJobStream(jobId);

  const load = useCallback(async () => {
    const detail = await api.book(id);
    setBook(detail);
    return detail;
  }, [id]);

  useEffect(() => {
    load().catch((caught) => setError(String(caught.message ?? '加载失败')));
  }, [load]);

  useEffect(() => {
    if (params.get('job') !== '1') return;
    fetch(`/api/jobs?bookId=${id}`, { credentials: 'include' })
      .then((response) => response.json())
      .then((jobs: Job[]) => {
        const active = jobs.find((item) => item.status === 'running' || item.status === 'queued') ?? jobs[0];
        if (active) setJobId(active.id);
      })
      .catch(() => undefined);
  }, [params, id]);

  useEffect(() => {
    if (job?.status === 'succeeded' || job?.status === 'failed') void load();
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

  const start = async (target?: number) => {
    const volumeIndex = target ?? volume;
    setVolume(volumeIndex);
    setBusy(true);
    setError('');
    try {
      const result = await api.generate(id, volumeIndex);
      setJobId(result.jobId);
    } catch (caught) {
      setError(String((caught as Error).message));
    } finally {
      setBusy(false);
    }
  };

  if (!book) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-[13px] text-ink-faint">
        <Loader2 size={16} className="mr-2 animate-spin" /> 正在打开
      </div>
    );
  }

  const done = percent(book.progress.chapters, book.totalChapters);
  const totalVolumes = Math.ceil(book.totalChapters / book.volumeSize);
  const jobRunning = job?.status === 'running' || job?.status === 'queued';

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
              <span>{book.totalChapters} 章计划 · {totalVolumes} 卷 · 每章约 {book.wordsPerChapter} 字</span>
              <span>· {timeAgo(book.updatedAt)}更新</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/app/books/${id}/metrics`} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink hover:border-teal-500/40">
            <BarChart3 size={14} /> 质量看板
          </Link>
          <a href={exportUrl(id)} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[13px] text-ink hover:border-teal-500/40">
            <Download size={14} /> 导出 TXT
          </a>
          <div className="flex items-center gap-1 rounded-xl border border-ink/12 bg-white/70 p-1">
            <select
              className="h-7 rounded-lg bg-transparent px-2 text-[12.5px] outline-hidden"
              value={volume}
              onChange={(event) => setVolume(Number(event.target.value))}
            >
              {Array.from({ length: totalVolumes }, (_, index) => (
                <option key={index} value={index + 1}>第 {index + 1} 卷</option>
              ))}
            </select>
            <button
              onClick={() => void start()}
              disabled={busy || jobRunning}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-teal-600 px-2.5 text-[12.5px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
            >
              {jobRunning ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              {jobRunning ? '生成中' : '生成本卷'}
            </button>
          </div>
        </div>
      </header>

      {error ? <p className="mt-4 rounded-xl border border-brick/20 bg-brick/5 px-4 py-2.5 text-[12.5px] text-brick">{error}</p> : null}

      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_300px]">
        <div className="space-y-5">
          {job ? (
            <div className="surface p-4">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium">第 {job.volumeIndex} 卷 · {job.stage}</span>
                <span className="text-ink-faint">{job.completed} / {job.total || '—'}</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-ink/6">
                <div
                  className={cn('h-full rounded-full transition-all duration-500', job.status === 'failed' ? 'bg-brick' : 'bg-teal-500')}
                  style={{ width: `${job.total ? (job.completed / job.total) * 100 : 6}%` }}
                />
              </div>
              {job.error ? <p className="mt-2 text-[11.5px] text-brick">{job.error}</p> : null}
            </div>
          ) : null}

          {Array.from({ length: totalVolumes }, (_, i) => i + 1).map((volumeIndex) => {
            const chapters = grouped.get(volumeIndex) ?? [];
            const generated = chapters.length;
            return (
              <section key={volumeIndex} className="overflow-hidden rounded-2xl border border-ink/8 bg-white/65">
                <div className="flex items-center gap-3 border-b border-ink/8 px-5 py-3">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-teal-600/8 text-[12px] font-medium text-teal-700">
                    {volumeIndex}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium">第 {volumeIndex} 卷</p>
                    <p className="mt-0.5 text-[11.5px] text-ink-faint">
                      {generated} / {book.volumeSize} 章已生成
                      {generated === book.volumeSize ? ' · 本卷已完成' : ''}
                    </p>
                  </div>
                  {generated < book.volumeSize ? (
                    <button
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-teal-600/25 px-2.5 text-[12px] text-teal-700 transition hover:bg-teal-600/5 disabled:opacity-40"
                      disabled={busy || jobRunning}
                      onClick={() => void start(volumeIndex)}
                    >
                      生成本卷
                    </button>
                  ) : null}
                </div>

                {chapters.length === 0 ? (
                  <p className="px-5 py-6 text-[12.5px] text-ink-faint">
                    尚未生成。蓝图会在首次触发时自动补齐 {book.volumeSize} 章分工。
                  </p>
                ) : (
                  <ul className="divide-y divide-ink/6">
                    {chapters.map((chapter) => (
                      <li key={chapter.id}>
                        <Link
                          to={`/app/chapters/${chapter.id}`}
                          className="group flex items-center gap-3 px-5 py-3 transition hover:bg-paper-warm/60"
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta(chapter.status).dot)} />
                          <span className="w-8 text-[11.5px] tabular-nums text-ink-faint">{chapter.chapterIndex}</span>
                          <span className="min-w-0 flex-1 truncate text-[13px]">{chapter.title}</span>
                          <span className="hidden text-[11.5px] text-ink-faint sm:block">{formatWords(chapter.wordCount)} 字</span>
                          <span className="hidden w-14 text-right text-[11.5px] text-ink-faint md:block">
                            {chapter.rounds > 1 ? `${chapter.rounds} 轮` : '一次过'}
                          </span>
                          <StatusChip status={chapter.status} />
                          <ChevronRight size={14} className="text-ink-faint transition group-hover:translate-x-0.5 group-hover:text-teal-700" />
                        </Link>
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
            <p className="label">设定卡</p>
            <p className="mt-2.5 line-clamp-3 text-[12.5px] leading-relaxed text-ink-soft">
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
          </div>

          <div className="rounded-2xl border border-teal-600/20 bg-teal-600/[0.04] p-5">
            <p className="text-[12.5px] font-medium text-teal-800">触发提示</p>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
              一次触发只生成一卷。已存在的章节会自动跳过，可以放心重复触发。
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
