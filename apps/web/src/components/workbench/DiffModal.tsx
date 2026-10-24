import { useCallback, useEffect, useState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { api } from '../../lib/api';
import type { VersionItem } from '../../lib/types';
import { diffParagraphs } from '../../lib/diff';
import { timeAgo } from '../../lib/format';

export function DiffModal({
  open,
  onClose,
  chapterId,
  currentContent,
  onRollback,
}: {
  open: boolean;
  onClose: () => void;
  chapterId: string;
  currentContent: string;
  onRollback: (content: string, updatedAt: string) => void;
}) {
  const [versions, setVersions] = useState<VersionItem[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rollingBack, setRollingBack] = useState(false);

  const loadVersions = useCallback(async () => {
    setError('');
    try {
      const items = await api.versions(chapterId);
      setVersions(items);
      if (items.length) setSelected(items[0].version_no);
    } catch {
      setVersions([]);
      setError('版本列表加载失败，请重试');
    }
  }, [chapterId]);

  useEffect(() => {
    if (!open) return;
    void loadVersions();
  }, [open, loadVersions]);

  useEffect(() => {
    if (!open || selected == null) return;
    setLoading(true);
    setError('');
    api.version(chapterId, selected)
      .then((version) => setContent(version.content))
      .catch(() => {
        setContent('');
        setError('该版本内容加载失败，请换一个版本或重试');
      })
      .finally(() => setLoading(false));
  }, [open, chapterId, selected]);

  const rollback = async () => {
    if (selected == null || rollingBack) return;
    setRollingBack(true);
    setError('');
    try {
      const result = await api.rollback(chapterId, selected);
      onRollback(result.content, result.updatedAt);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '回滚失败，请稍后重试');
    } finally {
      setRollingBack(false);
    }
  };

  const diff = diffParagraphs(content, currentContent);

  return (
    <Modal open={open} onClose={onClose} title="版本对比" subtitle="左侧为历史版本，右侧为当前正文" width="max-w-5xl">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-9 rounded-lg border border-ink/12 bg-white px-2.5 text-[12.5px]"
          value={selected ?? ''}
          onChange={(event) => setSelected(Number(event.target.value))}
        >
          {versions.map((version) => (
            <option key={version.version_no} value={version.version_no}>
              v{version.version_no} · {version.source} · {timeAgo(version.created_at)}
            </option>
          ))}
        </select>
        <span className="ml-auto text-[11.5px] text-ink-faint">
          共 {versions.length} 个版本
        </span>
        <button
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink/12 bg-white px-3 text-[12.5px] transition hover:border-clay/40 hover:text-clay disabled:opacity-40"
          disabled={selected == null || rollingBack}
          onClick={() => void rollback()}
        >
          {rollingBack ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
          {rollingBack ? '回滚中' : '回滚到该版本'}
        </button>
      </div>

      {error ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
          <span>{error}</span>
          {versions.length === 0 ? (
            <button onClick={() => void loadVersions()} className="underline">重试</button>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div className="flex h-48 items-center justify-center text-[12.5px] text-ink-faint">
          <Loader2 size={15} className="mr-2 animate-spin" /> 载入版本
        </div>
      ) : (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {[{ title: '历史版本', ops: diff.left }, { title: '当前正文', ops: diff.right }].map((column) => (
            <div key={column.title} className="rounded-xl border border-ink/8 bg-white/60">
              <p className="border-b border-ink/8 px-3 py-2 text-[11.5px] text-ink-faint">{column.title}</p>
              <div className="max-h-[46vh] space-y-2 overflow-auto px-3 py-3 font-serif text-[13px] leading-[1.9]">
                {column.ops.map((op, index) => (
                  <p
                    key={`${column.title}-${index}`}
                    className={
                      op.type === 'del'
                        ? 'rounded bg-brick/[0.07] px-1 text-ink/70 line-through decoration-brick/30'
                        : op.type === 'add'
                          ? 'rounded bg-moss/[0.09] px-1'
                          : ''
                    }
                  >
                    {op.text}
                  </p>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
