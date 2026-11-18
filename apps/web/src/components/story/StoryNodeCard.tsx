import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { StoryNode } from '../../lib/types';
import { STATUS_COLOR, STATUS_LABEL, hookLabel, nodeCharacters } from '../../lib/storyGraph';

export interface StoryNodeData extends Record<string, unknown> {
  story: StoryNode;
  highlighted: boolean;
  dimmed: boolean;
}

export const StoryNodeCard = memo(function StoryNodeCard({ data, selected }: NodeProps) {
  const { story, highlighted, dimmed } = data as StoryNodeData;
  return (
    <div
      className={[
        'w-[210px] rounded-xl border bg-white px-3 py-2.5 shadow-sm transition',
        selected ? 'border-teal-600 ring-2 ring-teal-600/20' : 'border-ink/12',
        highlighted ? 'ring-2 ring-clay/50' : '',
        dimmed ? 'opacity-30' : '',
      ].join(' ')}
    >
      <Handle type="target" position={Position.Left} className="!bg-ink/30" />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium tabular-nums text-ink-faint">第 {story.chapterIndex} 章</span>
        <span
          className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]"
          style={{ color: STATUS_COLOR[story.status], background: `${STATUS_COLOR[story.status]}14` }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[story.status] }} />
          {STATUS_LABEL[story.status]}
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-[12.5px] font-medium leading-snug text-ink">{story.title}</p>
      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-ink-soft">{story.task || '未设置本章任务'}</p>
      <div className="mt-2 flex items-center justify-between text-[10.5px] text-ink-faint">
        <span className="truncate">{nodeCharacters(story).slice(0, 2).join('、') || '—'}</span>
        <span className={story.hook ? 'text-clay' : ''}>{story.hook ? hookLabel(story) : '自然收束'}</span>
      </div>
      <Handle type="source" position={Position.Right} className="!bg-ink/30" />
    </div>
  );
});
