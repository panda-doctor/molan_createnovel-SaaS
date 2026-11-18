import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import type { StoryNode } from '../../lib/types';
import { STATUS_LABEL, hookLabel, nodeCharacters, nodeClues } from '../../lib/storyGraph';

function StatusPill({ node }: { node: StoryNode }) {
  return <span className={`chip text-[10.5px] ${node.status === 'needs_review' ? 'border-clay/30 text-clay' : node.status === 'generated' || node.status === 'approved' ? 'border-teal-600/25 text-teal-700' : 'border-ink/10 text-ink-faint'}`}>{STATUS_LABEL[node.status]}</span>;
}

function Empty({ text }: { text: string }) {
  return <div className="surface p-10 text-center text-[12.5px] text-ink-faint">{text}</div>;
}

export function StoryListView({ nodes, onSelect }: { nodes: StoryNode[]; onSelect: (chapter: number) => void }) {
  const [page, setPage] = useState(0);
  const pageSize = 100;
  const sorted = useMemo(() => [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex), [nodes]);
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, totalPages - 1);
  const rows = sorted.slice(current * pageSize, current * pageSize + pageSize);
  if (!nodes.length) return <Empty text="当前筛选没有章节节点" />;

  return (
    <div className="surface overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] text-left text-[12px]">
          <thead className="border-b border-ink/8 bg-ink/[0.025] text-[11px] text-ink-faint">
            <tr>
              <th className="px-3 py-2 font-medium">章</th>
              <th className="px-3 py-2 font-medium">标题 / 目标</th>
              <th className="px-3 py-2 font-medium">状态</th>
              <th className="px-3 py-2 font-medium">落点</th>
              <th className="px-3 py-2 font-medium">人物</th>
              <th className="px-3 py-2 font-medium">线索</th>
              <th className="px-3 py-2 font-medium">钩子</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((node) => (
              <tr key={node.chapterIndex} onClick={() => onSelect(node.chapterIndex)} className="cursor-pointer border-b border-ink/6 last:border-0 hover:bg-teal-600/[0.035]">
                <td className="px-3 py-2 tabular-nums text-ink-faint">{node.chapterIndex}</td>
                <td className="max-w-[280px] px-3 py-2">
                  <p className="truncate font-medium text-ink">{node.title}</p>
                  <p className="mt-0.5 line-clamp-1 text-[11px] text-ink-soft">{node.task || '未设置任务'}</p>
                </td>
                <td className="px-3 py-2"><StatusPill node={node} /></td>
                <td className="max-w-[220px] px-3 py-2 text-ink-soft"><span className="line-clamp-2">{node.endingNote || '—'}</span></td>
                <td className="max-w-[150px] px-3 py-2 text-ink-soft"><span className="line-clamp-2">{nodeCharacters(node).join('、') || '—'}</span></td>
                <td className="max-w-[150px] px-3 py-2 text-ink-soft"><span className="line-clamp-2">{nodeClues(node).join('、') || '—'}</span></td>
                <td className="max-w-[150px] px-3 py-2 text-ink-soft"><span className="line-clamp-2">{hookLabel(node)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totalPages > 1 ? (
        <div className="flex items-center justify-end gap-2 border-t border-ink/8 px-3 py-2 text-[11.5px] text-ink-faint">
          <button onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0} className="rounded-md p-1 hover:bg-ink/5 disabled:opacity-30"><ChevronLeft size={14} /></button>
          {current + 1} / {totalPages}
          <button onClick={() => setPage(Math.min(totalPages - 1, current + 1))} disabled={current >= totalPages - 1} className="rounded-md p-1 hover:bg-ink/5 disabled:opacity-30"><ChevronRight size={14} /></button>
        </div>
      ) : null}
    </div>
  );
}

export function StoryTimelineView({ nodes, onSelect }: { nodes: StoryNode[]; onSelect: (chapter: number) => void }) {
  const groups = useMemo(() => {
    const map = new Map<number, StoryNode[]>();
    for (const node of [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex)) {
      const list = map.get(node.volumeIndex) ?? [];
      list.push(node);
      map.set(node.volumeIndex, list);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [nodes]);
  if (!nodes.length) return <Empty text="当前筛选没有章节节点" />;

  return (
    <div className="space-y-5">
      {groups.map(([volume, volumeNodes]) => (
        <section key={volume} className="surface p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[13px] font-medium">第 {volume} 卷</h3>
            <span className="text-[11px] text-ink-faint">{volumeNodes.length} 章</span>
          </div>
          <div className="relative space-y-2 border-l border-ink/12 pl-5">
            {volumeNodes.map((node) => (
              <button key={node.chapterIndex} onClick={() => onSelect(node.chapterIndex)} className="relative block w-full rounded-xl border border-ink/8 bg-white/70 px-3 py-2 text-left transition hover:border-teal-500/40">
                <span className="absolute -left-[25px] top-3 h-2.5 w-2.5 rounded-full border-2 border-white bg-teal-600" />
                <div className="flex items-center gap-2">
                  <span className="text-[11px] tabular-nums text-ink-faint">第 {node.chapterIndex} 章</span>
                  <StatusPill node={node} />
                  {node.hook ? <span className="text-[10.5px] text-clay">{hookLabel(node)}</span> : null}
                </div>
                <p className="mt-1 truncate text-[12.5px] font-medium">{node.title}</p>
                <p className="mt-0.5 line-clamp-1 text-[11px] text-ink-soft">{node.task || '未设置任务'}</p>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function StorySwimlaneView({ nodes, onSelect }: { nodes: StoryNode[]; onSelect: (chapter: number) => void }) {
  const chapters = useMemo(() => [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex), [nodes]);
  const characters = useMemo(() => [...new Set(chapters.flatMap(nodeCharacters))].sort(), [chapters]);
  if (!nodes.length) return <Empty text="当前筛选没有章节节点" />;
  if (!characters.length) return <Empty text="本章节还没有人物数据；新版蓝图生成后会显示人物泳道" />;
  if (chapters.length > 60) {
    return <Empty text="泳道视图最多显示 60 章，请先按卷筛选" />;
  }

  return (
    <div className="surface overflow-hidden">
      <div className="overflow-x-auto">
        <div className="min-w-max">
          <div className="flex border-b border-ink/8 bg-ink/[0.025]">
            <div className="sticky left-0 z-10 w-[110px] shrink-0 border-r border-ink/8 bg-[#faf7f0] px-3 py-2 text-[11px] text-ink-faint">人物</div>
            {chapters.map((node) => (
              <button key={node.chapterIndex} onClick={() => onSelect(node.chapterIndex)} className="w-[96px] shrink-0 border-r border-ink/6 px-1.5 py-2 text-left text-[10.5px] text-ink-faint hover:text-ink">
                第 {node.chapterIndex} 章
              </button>
            ))}
          </div>
          {characters.map((name) => (
            <div key={name} className="flex border-b border-ink/6 last:border-0">
              <div className="sticky left-0 z-10 w-[110px] shrink-0 truncate border-r border-ink/8 bg-[#faf7f0] px-3 py-2 text-[12px] font-medium">{name}</div>
              {chapters.map((node) => {
                const active = nodeCharacters(node).includes(name);
                return (
                  <button
                    key={node.chapterIndex}
                    onClick={() => active && onSelect(node.chapterIndex)}
                    className={`h-11 w-[96px] shrink-0 border-r border-ink/6 px-1.5 text-left text-[10.5px] ${active ? 'bg-teal-600/8 text-teal-800' : 'text-ink-faint/40'}`}
                    title={active ? node.title : undefined}
                  >
                    {active ? <span className="line-clamp-2">{node.task || node.title}</span> : '—'}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ExportTableButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button disabled={disabled} onClick={onClick} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 bg-white px-2.5 text-[12px] text-ink-soft transition hover:border-teal-500/40 disabled:opacity-40">
      <Download size={13} /> 进度表
    </button>
  );
}
