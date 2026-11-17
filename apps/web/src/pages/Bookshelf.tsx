import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, BookPlus, Download, Plus, Search } from 'lucide-react';
import { ApiError, api, downloadBooksBatch } from '../lib/api';
import type { BookSummary } from '../lib/types';
import { PLATFORM_LABEL, cn, coverGradient, formatWords, percent, timeAgo } from '../lib/format';
import { ProgressRing } from '../components/ui/ProgressRing';
import { PageError, PageLoading } from '../components/ui/PageState';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { UpgradeDialog } from '../components/billing/UpgradeDialog';
import { useAuth } from '../hooks/useAuth';

export default function Bookshelf() {
  const { user, refresh } = useAuth();
  const [books, setBooks] = useState<BookSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [draftToDelete, setDraftToDelete] = useState<BookSummary | null>(null);
  const [deletingDraft, setDeletingDraft] = useState(false);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'updated' | 'progress' | 'review'>('updated');
  // 批量导出（工作室档功能）：格式选择与打包中的忙碌态
  const [batchFormat, setBatchFormat] = useState<'txt' | 'docx'>('txt');
  const [batchBusy, setBatchBusy] = useState(false);

  const loadBooks = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setBooks(await api.books());
    } catch (caught) {
      setBooks(null);
      setLoadError(caught instanceof ApiError ? caught.message : '书架加载失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  /**
   * 批量导出（工作室档）：把书架里已完成设定卡的作品打包成一个 zip。
   * 草稿（planning）没有正文，导出去只会是空文件，因此排除在外。
   */
  const exportBatch = useCallback(async () => {
    setError('');
    setBatchBusy(true);
    try {
      const ids = (books ?? []).filter((item) => item.status !== 'planning').map((item) => item.id);
      await downloadBooksBatch(batchFormat, ids);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '批量导出失败，请稍后重试');
    } finally {
      setBatchBusy(false);
    }
  }, [books, batchFormat]);

  /** 删除未完成草稿：立即释放方案额度，书架与 user.bookCount 同步刷新。 */
  const removeDraft = async (book: BookSummary) => {
    setDeletingDraft(true);
    setError('');
    try {
      await api.deleteBook(book.id);
      setBooks((previous) => (previous ?? []).filter((item) => item.id !== book.id));
      setDraftToDelete(null);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '删除失败，请稍后重试');
      setDraftToDelete(null);
    } finally {
      setDeletingDraft(false);
    }
  };

  // 限额的唯一事实源在服务端（apps/api/src/plans.ts）；前端不复制常量，
  // 拿不到 limits 时不猜数字，交给服务端在建书时裁决。
  const bookLimit = user?.limits?.books ?? Number.POSITIVE_INFINITY;
  const canCreate = !user?.trialExpired && (user?.bookCount ?? 0) < bookLimit;
  const limitHint = Number.isFinite(bookLimit)
    ? `当前方案最多 ${bookLimit} 本书，升级或删除旧书后可继续新建`
    : '升级或删除旧书后可继续新建';

  const summary = useMemo(() => {
    const items = books ?? [];
    return {
      books: items.length,
      words: items.reduce((sum, book) => sum + book.wordTotal, 0),
      review: items.reduce((sum, book) => sum + book.needsReview, 0),
    };
  }, [books]);

  const visibleBooks = useMemo(() => {
    const items = books ?? [];
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? items.filter((book) => book.title.toLowerCase().includes(needle) || book.genre.toLowerCase().includes(needle))
      : items;
    const next = [...filtered];
    if (sort === 'progress') {
      next.sort((a, b) => percent(b.chapterCount, b.totalChapters) - percent(a.chapterCount, a.totalChapters));
    } else if (sort === 'review') {
      next.sort((a, b) => b.needsReview - a.needsReview);
    } else {
      next.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    }
    return next;
  }, [books, query, sort]);

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label">书架</p>
          <h1 className="mt-2 font-serif text-[30px] leading-tight tracking-tight">
            {user?.name ? `${user.name}，` : ''}今天写哪一本？
          </h1>
        </div>
        {canCreate ? (
          <Link
            to="/app/books/new?new=1"
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white transition hover:bg-teal-500"
          >
            <Plus size={15} />
            开新书
          </Link>
        ) : (
          <button
            onClick={() => setUpgradeOpen(true)}
            title={user?.trialExpired ? '免费试用已结束' : limitHint}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white transition hover:bg-teal-500"
          >
            <Plus size={15} />
            {user?.trialExpired ? '试用已结束 · 升级' : '已达上限 · 升级'}
          </button>
        )}
      </div>

      {/* 批量导出是工作室档功能：非工作室档不显示入口（服务端也会返回 403 兜底） */}
      {user?.plan === 'studio' && (books ?? []).some((item) => item.status !== 'planning') ? (
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <span className="text-[12px] text-ink-faint">工作室档：把全部作品打包成一个 zip</span>
          <select
            value={batchFormat}
            onChange={(event) => setBatchFormat(event.target.value === 'docx' ? 'docx' : 'txt')}
            disabled={batchBusy}
            aria-label="批量导出格式"
            className="h-9 rounded-xl border border-ink/12 bg-white/70 px-2.5 text-[13px] text-ink disabled:opacity-60"
          >
            <option value="txt">TXT</option>
            <option value="docx">DOCX</option>
          </select>
          <button
            onClick={() => void exportBatch()}
            disabled={batchBusy}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-3.5 text-[13px] transition hover:border-teal-500/40 disabled:opacity-60"
          >
            <Download size={14} />
            {batchBusy ? '打包中…' : '批量导出'}
          </button>
        </div>
      ) : null}

      <div className="mt-7 grid grid-cols-3 divide-x divide-ink/8 rounded-2xl border border-ink/8 bg-white/60">
        {[
          { label: '在写作品', value: String(summary.books) },
          { label: '累计正文', value: `${formatWords(summary.words)} 字` },
          { label: '待复审章节', value: String(summary.review) },
        ].map((item) => (
          <div key={item.label} className="px-5 py-4">
            <p className="text-[11.5px] text-ink-faint">{item.label}</p>
            <p className="mt-1 font-serif text-[22px] leading-none">{item.value}</p>
          </div>
        ))}
      </div>

      {books && books.length > 0 ? (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索书名或题材"
              aria-label="搜索书籍"
              className="field h-9 pl-9 text-[12.5px]"
            />
          </div>
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as 'updated' | 'progress' | 'review')}
            aria-label="书架排序"
            className="h-9 rounded-xl border border-ink/12 bg-white/70 px-3 text-[12.5px] text-ink-soft outline-hidden"
          >
            <option value="updated">最近更新</option>
            <option value="progress">进度从高到低</option>
            <option value="review">待复审优先</option>
          </select>
        </div>
      ) : null}

      {error ? <p className="mt-6 rounded-xl border border-brick/20 bg-brick/5 px-4 py-3 text-[13px] text-brick">{error}</p> : null}

      {loading ? (
        <PageLoading label="正在整理书架" />
      ) : loadError ? (
        <PageError
          title="书架加载失败"
          message={loadError}
          onRetry={() => void loadBooks()}
          backTo="/"
          backLabel="返回首页"
        />
      ) : !books || books.length === 0 ? (
        <div className="mt-12 rounded-2xl border border-dashed border-ink/15 bg-white/40 px-8 py-16 text-center">
          <BookPlus size={28} className="mx-auto text-teal-600/60" />
          <h2 className="mt-4 font-serif text-[22px]">书架还空着</h2>
          <p className="mx-auto mt-2 max-w-sm text-[13.5px] leading-relaxed text-ink-soft">
            用一句设定建第一本书：选择题材与平台，生成设定卡，再决定要不要开第一卷。
          </p>
          <Link
            to="/app/books/new?new=1"
            className="mt-6 inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white hover:bg-teal-500"
          >
            建第一本书
            <ArrowUpRight size={14} />
          </Link>
        </div>
      ) : visibleBooks.length === 0 ? (
        <div className="mt-12 rounded-2xl border border-dashed border-ink/15 bg-white/40 px-8 py-14 text-center">
          <p className="font-serif text-[20px]">没有找到匹配的书</p>
          <p className="mt-2 text-[13px] text-ink-soft">换个书名或题材关键词试试。</p>
          <button
            onClick={() => setQuery('')}
            className="mt-5 inline-flex h-9 items-center rounded-xl border border-ink/12 bg-white px-4 text-[13px] text-ink-soft transition hover:border-teal-500/40"
          >
            清空搜索
          </button>
        </div>
      ) : (
        <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {visibleBooks.map((book, index) => {
            const done = percent(book.chapterCount, book.totalChapters);
            // planning = 设定卡未完成：给「继续设定/删除草稿」入口，而不是直接进正文页
            const isDraft = book.status === 'planning';
            const shell = 'group animate-fade-up rounded-2xl border bg-white/70 p-4 transition duration-300 hover:-translate-y-1 hover:shadow-paper';

            const cover = (
              <>
                <div className={cn('relative flex aspect-[4/3] flex-col justify-between overflow-hidden rounded-xl bg-linear-to-br p-5 text-paper', coverGradient(book.id))}>
                  <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_80%_0%,rgba(255,255,255,0.28),transparent_55%)]" />
                  <div className="flex items-start justify-between">
                    <span className="rounded-full border border-paper/25 px-2 py-0.5 text-[10.5px] tracking-wider">
                      {PLATFORM_LABEL[book.platform]}
                    </span>
                    {isDraft ? (
                      <span className="rounded-full bg-clay/90 px-2 py-0.5 text-[10.5px] font-medium text-white">
                        设定未完成
                      </span>
                    ) : book.needsReview > 0 ? (
                      <span className="rounded-full bg-clay/90 px-2 py-0.5 text-[10.5px] font-medium text-white">
                        {book.needsReview} 章待复审
                      </span>
                    ) : null}
                  </div>
                  <div>
                    <h2 className="font-serif text-[21px] leading-snug tracking-tight text-balance">{book.title}</h2>
                    <p className="mt-1.5 text-[11.5px] text-paper/65">{book.genre}</p>
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-4 px-1">
                  <div className="relative grid place-items-center">
                    <ProgressRing value={done} size={46} />
                    <span className="absolute text-[10.5px] font-medium tabular-nums text-teal-700">{done}%</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    {isDraft ? (
                      <p className="text-[13px] text-ink">设定卡待生成</p>
                    ) : (
                      <p className="text-[13px] text-ink">
                        {book.chapterCount} / {book.totalChapters} 章
                        <span className="mx-1.5 text-ink/20">·</span>
                        {formatWords(book.wordTotal)} 字
                      </p>
                    )}
                    <p className="mt-0.5 truncate text-[11.5px] text-ink-faint">
                      每章约 {book.wordsPerChapter} 字 · {timeAgo(book.updatedAt)}更新
                    </p>
                  </div>
                  <ArrowUpRight size={15} className="text-ink-faint transition group-hover:-translate-y-0.5 group-hover:text-teal-700" />
                </div>
              </>
            );

            if (isDraft) {
              return (
                <div
                  key={book.id}
                  className={cn(shell, 'border-dashed border-clay/30')}
                  style={{ animationDelay: `${index * 60}ms` }}
                >
                  {cover}
                  <div className="mt-3 flex items-center gap-2 px-1">
                    <Link
                      to={`/app/books/new?book=${book.id}`}
                      className="inline-flex h-8 flex-1 items-center justify-center rounded-lg bg-teal-600 px-3 text-[12.5px] font-medium text-white transition hover:bg-teal-500"
                    >
                      继续设定
                    </Link>
                    <button
                      onClick={() => setDraftToDelete(book)}
                      className="inline-flex h-8 items-center rounded-lg border border-ink/12 bg-white px-3 text-[12.5px] text-ink-soft transition hover:border-brick/30 hover:text-brick"
                    >
                      删除草稿
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <Link
                key={book.id}
                to={`/app/books/${book.id}`}
                className={cn(shell, 'border-ink/8 hover:border-teal-600/25')}
                style={{ animationDelay: `${index * 60}ms` }}
              >
                {cover}
              </Link>
            );
          })}

          {canCreate ? (
            <Link
              to="/app/books/new?new=1"
              className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-ink/15 bg-white/30 text-ink-faint transition hover:border-teal-500/40 hover:bg-white/60 hover:text-teal-700"
            >
              <Plus size={24} />
              <span className="text-[13px]">再开一本</span>
            </Link>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(draftToDelete)}
        title={draftToDelete ? `删除《${draftToDelete.title}》草稿？` : '删除草稿'}
        description="删除后这本书的设定与已填内容无法恢复，方案额度会立即释放。"
        confirmLabel="删除草稿"
        tone="danger"
        busy={deletingDraft}
        onConfirm={() => {
          if (draftToDelete) void removeDraft(draftToDelete);
        }}
        onClose={() => setDraftToDelete(null)}
      />

      <UpgradeDialog
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        onUpgraded={refresh}
      />
    </div>
  );
}
