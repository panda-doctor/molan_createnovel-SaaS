import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Loader2 } from 'lucide-react';
import type { BookDetail } from '../../lib/types';
import { cn, statusMeta } from '../../lib/format';

export function ChapterTree({
  book,
  currentId,
  regeneratingChapterId,
  onNavigate,
}: {
  book: BookDetail | null;
  currentId: string;
  regeneratingChapterId?: string | null;
  onNavigate?: () => void;
}) {
  const [openVolumes, setOpenVolumes] = useState<Set<number>>(new Set());

  useEffect(() => {
    const current = book?.chapters.find((chapter) => chapter.id === currentId);
    const first = current?.volumeIndex ?? book?.chapters[0]?.volumeIndex;
    setOpenVolumes(first ? new Set([first]) : new Set());
  }, [book?.id, currentId]);

  if (!book) {
    return <aside className="h-full w-full shrink-0 border-r border-ink/8 bg-paper/70 lg:w-[268px]" />;
  }

  const toggleVolume = (volumeIndex: number) => {
    setOpenVolumes((previous) => {
      const next = new Set(previous);
      if (next.has(volumeIndex)) next.delete(volumeIndex);
      else next.add(volumeIndex);
      return next;
    });
  };

  const groups = new Map<number, BookDetail['chapters']>();
  for (const chapter of book.chapters) {
    const list = groups.get(chapter.volumeIndex) ?? [];
    list.push(chapter);
    groups.set(chapter.volumeIndex, list);
  }

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-r border-ink/8 bg-paper/70 lg:w-[268px]">
      <div className="border-b border-ink/8 px-4 py-3">
        <Link to={`/app/books/${book.id}`} className="text-[11px] uppercase tracking-[0.16em] text-ink-faint hover:text-teal-700">
          ← {book.title.slice(0, 14)}
        </Link>
        <p className="mt-1.5 text-[11.5px] text-ink-faint">
          {book.progress.chapters} / {book.totalChapters} 章 · {book.progress.needsReview} 待复审
        </p>
      </div>

      <div className="flex-1 overflow-auto px-2 py-3">
        {Array.from(groups.entries()).map(([volumeIndex, chapters]) => {
          const isOpen = openVolumes.has(volumeIndex);
          return (
          <div key={volumeIndex} className="mb-3">
            <button
              onClick={() => toggleVolume(volumeIndex)}
              aria-expanded={isOpen}
              className="flex w-full items-center gap-1 px-2 pb-1.5 text-left text-[10.5px] uppercase tracking-[0.18em] text-ink-faint transition hover:text-ink-soft"
            >
              <ChevronRight size={11} className={isOpen ? 'rotate-90 transition' : 'transition'} />
              第 {volumeIndex} 卷
              <span className="ml-auto normal-case tracking-normal">{chapters.length} 章</span>
            </button>
            {isOpen ? chapters.map((chapter) => {
              const active = chapter.id === currentId;
              const regenerating = chapter.id === regeneratingChapterId;
              const meta = statusMeta(chapter.status);
              return (
                <Link
                  key={chapter.id}
                  to={`/app/chapters/${chapter.id}`}
                  onClick={onNavigate}
                  className={cn(
                    'mb-0.5 flex items-center gap-2 rounded-lg px-2.5 py-[7px] text-[12.5px] transition',
                    active ? 'bg-teal-600/8 text-teal-800' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', meta.dot)} />
                  <span className="w-6 shrink-0 tabular-nums text-[11px] text-ink-faint">{chapter.chapterIndex}</span>
                  <span className="min-w-0 flex-1 truncate">{chapter.title.replace(/^第\d+章\s*/, '')}</span>
                  {regenerating ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-clay">
                      <Loader2 size={10} className="animate-spin" /> 重生成
                    </span>
                  ) : chapter.status === 'needs_review' ? (
                    <span className="text-[10px] text-clay">待审</span>
                  ) : null}
                </Link>
              );
            }) : null}
          </div>
          );
        })}
      </div>
    </aside>
  );
}
