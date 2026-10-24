import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronRight, Pencil, RefreshCw } from 'lucide-react';
import { api, errorText } from '../lib/api';
import type { BookMemory, BookMemoryChapter } from '../lib/types';
import { cn } from '../lib/format';
import { PageEmpty, PageError, PageLoading } from '../components/ui/PageState';

/**
 * 全书记忆总览：一屏看完每章摘要与「待更新」状态。
 * 摘要注入后续 3 章的提示词，这里用来快速发现「某章记忆漂了」，再点进工作台修正。
 * 数据来自 GET /books/:id/memory，只含摘要字段，不含正文。
 */
export default function MemoryPage() {
  const { id = '' } = useParams();
  const [data, setData] = useState<BookMemory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onlyStale, setOnlyStale] = useState(false);
  const [query, setQuery] = useState('');
  const [openVolumes, setOpenVolumes] = useState<Set<number>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const memory = await api.bookMemory(id);
      setData(memory);
      // 默认展开「第一个待更新所在卷」，没有则展开第一卷
      const stale = memory.chapters.find((chapter) => chapter.summaryStale);
      const first = stale?.volumeIndex ?? memory.chapters[0]?.volumeIndex;
      setOpenVolumes(first ? new Set([first]) : new Set());
    } catch (caught) {
      setData(null);
      setError(errorText(caught, '记忆总览加载失败，请稍后重试'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    const items = data?.chapters ?? [];
    return items.filter((chapter) => {
      if (onlyStale && !chapter.summaryStale) return false;
      if (!needle) return true;
      return chapter.title.toLowerCase().includes(needle) || chapter.summary.toLowerCase().includes(needle);
    });
  }, [data, onlyStale, needle]);

  const groups = useMemo(() => {
    const map = new Map<number, BookMemoryChapter[]>();
    for (const chapter of filtered) {
      const list = map.get(chapter.volumeIndex) ?? [];
      list.push(chapter);
      map.set(chapter.volumeIndex, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [filtered]);

  const toggleVolume = (volumeIndex: number) => {
    setOpenVolumes((previous) => {
      const next = new Set(previous);
      if (next.has(volumeIndex)) next.delete(volumeIndex);
      else next.add(volumeIndex);
      return next;
    });
  };

  if (loading) return <PageLoading label="正在整理记忆" />;

  if (error || !data) {
    return (
      <PageError
        title="记忆总览加载失败"
        message={error || '记忆总览加载失败，请稍后重试'}
        onRetry={() => void load()}
        backTo={`/app/books/${id}`}
        backLabel="返回书籍"
      />
    );
  }

  if (data.chapters.length === 0) {
    return (
      <PageEmpty
        title="还没有章节记忆"
        description="生成第一章后，系统会写入 150–250 字摘要，并注入后续 3 章的提示词。"
        backTo={`/app/books/${id}`}
        backLabel="返回书籍"
      />
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-6 py-10">
      <Link to={`/app/books/${id}`} className="inline-flex items-center gap-1.5 text-[13px] text-ink-soft transition hover:text-ink">
        <ArrowLeft size={14} /> 返回书籍
      </Link>

      <header className="mt-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label">记忆总览</p>
          <h1 className="mt-2 font-serif text-[28px] leading-tight tracking-tight">{data.title}</h1>
          <p className="mt-2 text-[13px] text-ink-soft">
            {data.totals.chapters} 章已写入摘要
            {data.totals.stale > 0 ? ` · ${data.totals.stale} 章待更新` : ' · 全部已同步'}
            {data.totals.empty > 0 ? ` · ${data.totals.empty} 章暂无摘要` : ''}
          </p>
        </div>
        <button
          onClick={() => void load()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3 text-[12.5px] text-ink-soft transition hover:border-teal-500/40"
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </header>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索章节标题或摘要内容"
          aria-label="搜索记忆"
          className="field h-9 min-w-[220px] flex-1 text-[12.5px]"
        />
        <label className="flex items-center gap-2 text-[12.5px] text-ink-soft">
          <input
            type="checkbox"
            checked={onlyStale}
            onChange={(event) => setOnlyStale(event.target.checked)}
            className="h-3.5 w-3.5 rounded border-ink/20 accent-teal-600"
          />
          只看待更新
        </label>
      </div>

      {groups.length === 0 ? (
        <div className="mt-10 rounded-2xl border border-dashed border-ink/15 bg-white/40 px-8 py-14 text-center">
          <p className="font-serif text-[20px]">没有匹配的记忆</p>
          <p className="mt-2 text-[13px] text-ink-soft">换个关键词，或取消「只看待更新」。</p>
        </div>
      ) : (
        <div className="mt-6 space-y-3">
          {groups.map(([volumeIndex, chapters]) => {
            const isOpen = openVolumes.has(volumeIndex);
            const staleCount = chapters.filter((chapter) => chapter.summaryStale).length;
            return (
              <section key={volumeIndex} className="surface overflow-hidden p-0">
                <button
                  onClick={() => toggleVolume(volumeIndex)}
                  aria-expanded={isOpen}
                  className="flex w-full items-center gap-2 px-5 py-3.5 text-left transition hover:bg-paper-warm/40"
                >
                  <ChevronRight size={14} className={cn('text-ink-faint', isOpen && 'rotate-90')} />
                  <span className="text-[13px] font-medium">第 {volumeIndex} 卷</span>
                  <span className="text-[11.5px] text-ink-faint">{chapters.length} 章</span>
                  {staleCount > 0 ? (
                    <span className="chip border-clay/25 bg-clay/[0.07] text-clay">{staleCount} 章待更新</span>
                  ) : null}
                </button>

                {isOpen ? (
                  <ul className="divide-y divide-ink/6 border-t border-ink/8">
                    {chapters.map((chapter) => (
                      <li key={chapter.id} className="flex items-start gap-3 px-5 py-3.5">
                        <span className="mt-0.5 w-8 shrink-0 text-[11.5px] tabular-nums text-ink-faint">
                          {chapter.chapterIndex}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[12.5px] font-medium">{chapter.title || `第 ${chapter.chapterIndex} 章`}</span>
                            {chapter.summaryStale ? (
                              <span className="chip border-clay/25 bg-clay/[0.07] text-clay">待更新</span>
                            ) : null}
                            {!chapter.summary.trim() ? (
                              <span className="chip border-ink/12 bg-ink/5 text-ink-faint">暂无摘要</span>
                            ) : null}
                          </div>
                          <p className={cn(
                            'mt-1 text-[12px] leading-relaxed',
                            chapter.summary.trim() ? 'text-ink-soft' : 'text-ink-faint',
                          )}>
                            {chapter.summary.trim() || '这一章还没有写入摘要，可在工作台「记忆」页签手动重算。'}
                          </p>
                        </div>
                        <Link
                          to={`/app/chapters/${chapter.id}`}
                          className="mt-0.5 inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-ink/12 bg-white/70 px-2.5 text-[11.5px] text-ink-soft transition hover:border-teal-500/40 hover:text-teal-700"
                        >
                          <Pencil size={11} /> 修正
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      )}

      <p className="mt-6 text-[11.5px] leading-relaxed text-ink-faint">
        摘要会随人工改稿或回滚自动重算（标记「待更新」时）。若模型把措辞写错，可直接进入工作台的「记忆」页签手动修正。
      </p>
    </div>
  );
}