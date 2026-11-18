import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { StoryNode } from '../../lib/types';
import { STATUS_COLOR, STATUS_LABEL, hookLabel, nodeCharacters, nodeClues } from '../../lib/storyGraph';

export interface StoryNodeData extends Record<string, unknown> {
  story: StoryNode;
  highlighted: boolean;
  dimmed: boolean;
}

export const StoryNodeCard = memo(function StoryNodeCard({ data, selected }: NodeProps) {
  const { story, highlighted, dimmed } = data as StoryNodeData;
  const characters = nodeCharacters(story);
  const clues = nodeClues(story);
  return (
    <div
      className={[
        'w-[280px] rounded-xl border bg-white px-3 py-2.5 shadow-sm transition',
        selected ? 'border-teal-600 ring-2 ring-teal-600/20' : 'border-ink/12',
        highlighted ? 'ring-2 ring-clay/50' : '',
        dimmed ? 'opacity-25' : '',
      ].join(' ')}
    >
      <Handle type="target" position={Position.Left} className="!bg-ink/30" />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium tabular-nums text-ink-faint">第 {story.chapterIndex} 章 · 第 {story.volumeIndex} 卷</span>
        <span
          className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]"
          style={{ color: STATUS_COLOR[story.status], background: `${STATUS_COLOR[story.status]}14` }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[story.status] }} />
          {STATUS_LABEL[story.status]}
        </span>
      </div>
      <p className="mt-1 line-clamp-1 text-[13px] font-medium leading-snug text-ink">{story.title}</p>

      <div className="mt-2 space-y-1.5 border-t border-ink/6 pt-2 text-[11px] leading-snug">
        <p className="flex gap-1.5">
          <span className="w-7 shrink-0 text-ink-faint">目标</span>
          <span className="line-clamp-2 text-ink-soft">{story.task || story.goal || '未设置'}</span>
        </p>
        <p className="flex gap-1.5">
          <span className="w-7 shrink-0 text-ink-faint">落点</span>
          <span className="line-clamp-2 text-ink-soft">{story.endingNote || (story.endingMode ? story.endingMode : '未设置')}</span>
        </p>
        <p className="flex items-start gap-1.5">
          <span className="w-7 shrink-0 text-ink-faint">钩子</span>
          <span className={story.hook ? 'text-clay' : 'text-ink-faint'}>{story.hook ? hookLabel(story) : '无 · 自然收束'}</span>
        </p>
        <p className="flex items-start gap-1.5">
          <span className="w-7 shrink-0 text-ink-faint">人物</span>
          <span className="line-clamp-1 text-ink-soft">{characters.length ? characters.join('、') : '—'}</span>
        </p>
        <p className="flex items-start gap-1.5">
          <span className="w-7 shrink-0 text-ink-faint">线索</span>
          <span className="line-clamp-2 text-ink-soft">{clues.length ? clues.join('、') : '—'}</span>
        </p>
      </div>

      <Handle type="source" position={Position.Right} className="!bg-ink/30" />
    </div>
  );
});
