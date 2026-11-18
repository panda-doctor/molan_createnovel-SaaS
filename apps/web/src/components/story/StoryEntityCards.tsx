import { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { MapPin, UserRound, Search } from 'lucide-react';

export interface SceneNodeData extends Record<string, unknown> {
  scene: string;
  chapterIndex: number;
  highlighted: boolean;
  dimmed: boolean;
}

export interface CharacterNodeData extends Record<string, unknown> {
  name: string;
  chapters: number[];
  highlighted: boolean;
  dimmed: boolean;
}

export interface ClueNodeData extends Record<string, unknown> {
  clue: string;
  chapters: number[];
  highlighted: boolean;
  dimmed: boolean;
}

export const SceneNodeCard = memo(function SceneNodeCard({ data }: NodeProps) {
  const { scene, chapterIndex, highlighted, dimmed } = data as SceneNodeData;
  return (
    <div className={`w-[210px] rounded-xl border border-sky-700/15 bg-sky-50/90 px-3 py-2 shadow-sm ${highlighted ? 'ring-2 ring-clay/40' : ''} ${dimmed ? 'opacity-25' : ''}`}>
      <Handle type="target" position={Position.Left} className="!bg-sky-700/30" />
      <p className="text-[10px] text-sky-800/60">第 {chapterIndex} 章 · 场景</p>
      <p className="mt-1 line-clamp-3 text-[11.5px] leading-snug text-sky-950"><MapPin size={11} className="mr-1 inline" />{scene}</p>
    </div>
  );
});

export const CharacterNodeCard = memo(function CharacterNodeCard({ data }: NodeProps) {
  const { name, chapters, highlighted, dimmed } = data as CharacterNodeData;
  return (
    <div className={`w-[170px] rounded-xl border border-teal-700/15 bg-teal-50/90 px-3 py-2 shadow-sm ${highlighted ? 'ring-2 ring-clay/40' : ''} ${dimmed ? 'opacity-25' : ''}`}>
      <Handle type="target" position={Position.Left} className="!bg-teal-700/30" />
      <p className="flex items-center gap-1 text-[10px] text-teal-800/60"><UserRound size={10} /> 人物</p>
      <p className="mt-0.5 truncate text-[12.5px] font-medium text-teal-950">{name}</p>
      <p className="mt-0.5 text-[10px] text-teal-800/60">出场 {chapters.length} 章</p>
    </div>
  );
});

export const ClueNodeCard = memo(function ClueNodeCard({ data }: NodeProps) {
  const { clue, chapters, highlighted, dimmed } = data as ClueNodeData;
  return (
    <div className={`w-[170px] rounded-xl border border-amber-700/15 bg-amber-50/90 px-3 py-2 shadow-sm ${highlighted ? 'ring-2 ring-clay/40' : ''} ${dimmed ? 'opacity-25' : ''}`}>
      <Handle type="target" position={Position.Left} className="!bg-amber-700/30" />
      <p className="flex items-center gap-1 text-[10px] text-amber-800/60"><Search size={10} /> 线索</p>
      <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-amber-950">{clue}</p>
      <p className="mt-0.5 text-[10px] text-amber-800/60">关联 {chapters.length} 章</p>
    </div>
  );
});
