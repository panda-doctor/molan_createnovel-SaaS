import { ArrowRight, BookOpen, Link2, X } from 'lucide-react';
import type { StoryEdge, StoryNode } from '../../lib/types';
import { EDGE_LABEL, STATUS_LABEL, hookLabel, nodeCharacters, nodeClues } from '../../lib/storyGraph';

export function StoryDetailPanel({
  node, edges, onClose, onHighlightCharacter, onHighlightClue, onDeleteEdge, onOpenChapter,
}: {
  node: StoryNode;
  edges: StoryEdge[];
  onClose: () => void;
  onHighlightCharacter: (name: string) => void;
  onHighlightClue: (clue: string) => void;
  onDeleteEdge: (id: string) => void;
  onOpenChapter?: (chapterId: string) => void;
}) {
  const characters = nodeCharacters(node);
  const clues = nodeClues(node);
  const related = edges.filter((edge) => edge.source === node.chapterIndex || edge.target === node.chapterIndex);

  return (
    <aside className="surface flex h-full w-[320px] shrink-0 flex-col overflow-hidden">
      <div className="flex items-start justify-between border-b border-ink/8 px-5 py-4">
        <div>
          <p className="text-[11px] text-ink-faint">第 {node.chapterIndex} 章 · 第 {node.volumeIndex} 卷</p>
          <h2 className="mt-1 text-[16px] font-medium leading-snug">{node.title}</h2>
        </div>
        <button onClick={onClose} className="rounded-md p-1 text-ink-faint hover:bg-ink/5" aria-label="关闭详情">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[12.5px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px]">{STATUS_LABEL[node.status]}</span>
          <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px]">{node.wordCount.toLocaleString()} 字</span>
          {!node.structured ? (
            <span className="rounded-full bg-clay/10 px-2 py-0.5 text-[11px] text-clay">旧计划 · 无结构化节拍</span>
          ) : null}
        </div>

        <section>
          <p className="label">目标</p>
          <p className="mt-1.5 leading-relaxed text-ink-soft">{node.task || node.goal || '未设置本章任务'}</p>
        </section>

        <section>
          <p className="label">落点</p>
          <p className="mt-1.5 leading-relaxed text-ink-soft">
            {node.endingNote || (node.endingMode ? node.endingMode : '未设置具体落点')}
          </p>
        </section>

        <section>
          <p className="label">人物</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {characters.length ? characters.map((name) => (
              <button
                key={name}
                onClick={() => onHighlightCharacter(name)}
                className="rounded-full border border-teal-600/20 bg-teal-600/5 px-2 py-0.5 text-[11.5px] text-teal-800 hover:bg-teal-600/10"
              >
                {name}
              </button>
            )) : <span className="text-ink-faint">未记录</span>}
          </div>
        </section>

        <section>
          <p className="label">线索</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {clues.length ? clues.map((clue) => (
              <button
                key={clue}
                onClick={() => onHighlightClue(clue)}
                className="rounded-full border border-clay/25 bg-clay/[0.06] px-2 py-0.5 text-[11.5px] text-clay hover:bg-clay/10"
              >
                {clue}
              </button>
            )) : <span className="text-ink-faint">未记录</span>}
          </div>
        </section>

        <section>
          <p className="label">场景</p>
          <div className="mt-1.5 space-y-1">
            {node.scenes?.length ? node.scenes.map((scene) => (
              <p key={scene} className="rounded-lg bg-sky-700/[0.05] px-2 py-1 text-[11.5px] leading-relaxed text-sky-950">{scene}</p>
            )) : <span className="text-[11.5px] text-ink-faint">未记录</span>}
          </div>
        </section>

        <section>
          <p className="label">钩子类型</p>
          <p className="mt-1.5 text-ink-soft">
            {hookLabel(node)}
            {node.hook ? <span className="text-ink-faint"> · {node.hook.note}</span> : null}
          </p>
          {node.hook ? <p className="mt-1 text-[11px] text-ink-faint">绑定：{node.hook.tied_to}</p> : null}
        </section>

        <section>
          <p className="label">关系变化 / 冲突</p>
          {node.relationship ? (
            <p className="mt-1.5 leading-relaxed text-ink-soft">
              {node.relationship.characters.join('、')}：{node.relationship.from}
              <ArrowRight size={12} className="mx-1 inline" />
              {node.relationship.to}
            </p>
          ) : <p className="mt-1.5 text-ink-faint">未记录</p>}
          <p className="mt-1 text-[11px] text-ink-faint">冲突等级：{node.conflictLevel ?? '—'} / 4</p>
        </section>

        <section>
          <p className="label">关联连线</p>
          <div className="mt-1.5 space-y-1.5">
            {related.length ? related.map((edge) => (
              <div key={edge.id} className="flex items-center justify-between gap-2 rounded-lg border border-ink/8 px-2 py-1.5">
                <span className="truncate text-[11.5px] text-ink-soft">
                  <Link2 size={11} className="mr-1 inline" />
                  {edge.source} → {edge.target} · {edge.label || EDGE_LABEL[edge.type]}
                </span>
                <button onClick={() => onDeleteEdge(edge.id)} className="text-[11px] text-ink-faint hover:text-brick">删除</button>
              </div>
            )) : <p className="text-ink-faint">暂无手动连线；在画布上从节点右侧拖到另一节点即可创建</p>}
          </div>
        </section>

        {node.hasChapter && node.chapterId && onOpenChapter ? (
          <button
            onClick={() => onOpenChapter(node.chapterId!)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 px-2.5 text-[12px] text-ink-soft hover:border-teal-500/40"
          >
            <BookOpen size={13} /> 查看本章正文
          </button>
        ) : null}
      </div>
    </aside>
  );
}
