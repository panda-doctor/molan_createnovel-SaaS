import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronRight, Repeat2 } from 'lucide-react';
import type { StoryNode } from '../../lib/types';
import { STATUS_COLOR, STATUS_LABEL, hookLabel } from '../../lib/storyGraph';

export interface RootNodeData extends Record<string, unknown> {
  bookTitle: string;
  generated: number;
  total: number;
}

export function MindRootCard({ data }: NodeProps) {
  const { bookTitle, generated, total } = data as RootNodeData;
  const percent = total ? Math.round((generated / total) * 100) : 0;
  return (
    <div className="w-[250px] rounded-2xl bg-teal-950 px-4 py-4 text-white shadow-paper">
      <p className="text-[10px] uppercase tracking-[0.18em] text-white/50">故事进度</p>
      <p className="mt-1 line-clamp-2 font-serif text-[19px] leading-tight">{bookTitle}</p>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/15">
        <div className="h-full rounded-full bg-white/70 transition-all" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-1.5 text-[10.5px] text-white/60">{generated} / {total} 章已生成</p>
      <Handle type="source" position={Position.Right} className="!bg-white/40" />
    </div>
  );
}

export interface VolumeNodeData extends Record<string, unknown> {
  volumeIndex: number;
  title: string;
  total: number;
  counts: { generated: number; needsReview: number; approved: number; planned: number; strong: number; light: number; none: number; repeat: number };
  expanded: boolean;
}

export function MindVolumeCard({ data, selected }: NodeProps) {
  const { volumeIndex, title, total, counts, expanded } = data as VolumeNodeData;
  return (
    <div className={`w-[230px] rounded-xl border bg-white px-3 py-2.5 shadow-sm ${selected ? 'border-teal-600' : 'border-ink/12'}`}>
      <Handle type="target" position={Position.Left} className="!bg-ink/25" />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-ink-faint">第 {volumeIndex} 卷</span>
        <span className="inline-flex items-center gap-1 text-[10.5px] text-ink-faint">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {counts.generated}/{total}
        </span>
      </div>
      <p className="mt-0.5 truncate text-[12.5px] font-medium text-ink">{title}</p>
      <div className="mt-2 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-ink/5">
        {([
          ['generated', counts.generated],
          ['needsReview', counts.needsReview],
          ['approved', counts.approved],
          ['planned', counts.planned],
        ] as const).map(([key, value]) => value > 0 ? (
          <span
            key={key}
            className="h-full"
            style={{
              width: `${(value / Math.max(1, total)) * 100}%`,
              background: key === 'needsReview' ? STATUS_COLOR.needs_review : key === 'approved' ? STATUS_COLOR.approved : key === 'generated' ? STATUS_COLOR.generated : STATUS_COLOR.planned,
            }}
          />
        ) : null)}
      </div>
      <p className="mt-1.5 text-[9.5px] text-ink-faint">
        强 <span className="text-clay">{counts.strong}</span> · 轻 <span className="text-sky-700">{counts.light}</span>
        {' · '}无 {counts.none}
        {counts.repeat ? <> · <span className="text-amber-700">同前 {counts.repeat}</span></> : null}
      </p>
      <Handle type="source" position={Position.Right} className="!bg-ink/25" />
    </div>
  );
}

export interface MindMoreData extends Record<string, unknown> {
  volumeIndex: number;
  hidden: number;
}

export function MindMoreCard({ data }: NodeProps) {
  const { hidden } = data as MindMoreData;
  return (
    <div className="w-[150px] rounded-lg border border-dashed border-ink/25 bg-white/70 px-2.5 py-2 text-center shadow-sm">
      <Handle type="target" position={Position.Left} className="!bg-ink/20" />
      <p className="text-[11px] font-medium text-ink-soft">还有 {hidden} 章</p>
      <p className="mt-0.5 text-[10px] text-teal-700">点此展开全部 →</p>
    </div>
  );
}

export interface MindChapterData extends Record<string, unknown> {
  node: StoryNode;
  repeatEnding: boolean;
  repeatHook: boolean;
  highlighted: boolean;
  dimmed: boolean;
}

export function MindChapterCard({ data, selected }: NodeProps) {
  const { node, repeatEnding, repeatHook, highlighted, dimmed } = data as MindChapterData;
  const repeat = repeatEnding || repeatHook;
  return (
    <div
      className={[
        'w-[270px] rounded-lg border bg-white px-2.5 py-2 shadow-sm transition',
        selected ? 'border-teal-600 ring-2 ring-teal-600/15' : 'border-ink/10',
        highlighted ? 'ring-2 ring-clay/40' : '',
        dimmed ? 'opacity-30' : '',
      ].join(' ')}
    >
      <Handle type="target" position={Position.Left} className="!bg-ink/20" />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] tabular-nums text-ink-faint">第 {node.chapterIndex} 章</span>
        <span className="inline-flex items-center gap-1 text-[10px]" style={{ color: STATUS_COLOR[node.status] }}>
          <i className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[node.status] }} />
          {STATUS_LABEL[node.status]}
        </span>
      </div>
      <p className="mt-0.5 line-clamp-1 text-[12px] font-medium text-ink">{node.title}</p>
      <p className="mt-0.5 line-clamp-1 text-[10.5px] text-ink-soft">{node.task || node.goal || '未设置目标'}</p>
      <div className="mt-1.5 flex items-center gap-1.5">
        <span className={`rounded px-1.5 py-0.5 text-[9.5px] ${node.hook ? 'bg-clay/10 text-clay' : 'bg-ink/5 text-ink-faint'}`}>
          {node.hook ? hookLabel(node) : '无钩子'}
        </span>
        {repeat ? (
          <span
            className="inline-flex items-center gap-0.5 rounded bg-amber-500/10 px-1.5 py-0.5 text-[9.5px] text-amber-700"
            title={repeatEnding && repeatHook ? '与上一章同款结尾和钩子' : repeatEnding ? '与上一章同款结尾' : '与上一章同类型钩子'}
          >
            <Repeat2 size={9} /> 同前
          </span>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} className="!bg-ink/20" />
    </div>
  );
}
