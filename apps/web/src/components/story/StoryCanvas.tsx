import { useEffect, useMemo } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { StoryEdge, StoryEdgeType, StoryNode } from '../../lib/types';
import { EDGE_COLOR, EDGE_LABEL, STATUS_COLOR, defaultTimeEdges, nodeCharacters, nodeClues, nodeScenes } from '../../lib/storyGraph';
import { StoryNodeCard, type StoryNodeData } from './StoryNodeCard';
import {
  CharacterNodeCard,
  ClueNodeCard,
  SceneNodeCard,
  type CharacterNodeData,
  type ClueNodeData,
  type SceneNodeData,
} from './StoryEntityCards';

interface StoryCanvasProps {
  nodes: StoryNode[];
  positions: Record<string, { x: number; y: number }>;
  manualEdges: StoryEdge[];
  showTime: boolean;
  showAssociations: boolean;
  selectedChapter: number | null;
  highlightCharacters: string[];
  highlightClues: string[];
  edgeType: StoryEdgeType;
  fitKey: string;
  onSelect: (chapter: number | null) => void;
  onDragStop: (chapter: number, x: number, y: number) => void;
  onConnect: (source: number, target: number, type: StoryEdgeType) => void;
  onDeleteEdge: (id: string) => void;
  onEntityClick?: (kind: 'character' | 'clue', value: string) => void;
}

interface LaneData extends Record<string, unknown> {
  label: string;
  hint: string;
  color: string;
}

function LaneNode({ data }: { data: LaneData }) {
  return (
    <div className="w-[270px] rounded-xl border border-dashed px-3 py-2" style={{ borderColor: `${data.color}55`, background: `${data.color}08` }}>
      <p className="text-[12px] font-medium" style={{ color: data.color }}>{data.label}</p>
      <p className="mt-0.5 text-[10px] text-ink-faint">{data.hint}</p>
    </div>
  );
}

const LANES = {
  chapter: { x: 30, color: '#2f8f6b', label: '章节', hint: '目标 · 落点 · 钩子 · 人物 · 线索' },
  scene: { x: 370, color: '#0369a1', label: '场景', hint: '本章发生的场景/地点' },
  character: { x: 650, color: '#0f766e', label: '人物', hint: '出场人物与章号' },
  clue: { x: 900, color: '#b45309', label: '线索', hint: '线索/道具与埋设章' },
};

function StoryFlow({
  nodes, positions, manualEdges, showTime, showAssociations, selectedChapter, highlightCharacters, highlightClues,
  edgeType, fitKey, onSelect, onDragStop, onConnect, onDeleteEdge, onEntityClick,
}: StoryCanvasProps) {
  const { fitView } = useReactFlow();
  const activeHighlight = highlightCharacters.length > 0 || highlightClues.length > 0;
  const sorted = useMemo(() => [...nodes].sort((a, b) => a.chapterIndex - b.chapterIndex), [nodes]);

  const chapterYs = useMemo(() => {
    const map = new Map<number, number>();
    sorted.forEach((node, index) => map.set(node.chapterIndex, 100 + index * 300));
    return map;
  }, [sorted]);

  const sceneCards = useMemo(() => {
    const cards: Array<SceneNodeData & { id: string }> = [];
    for (const node of sorted) {
      const scenes = nodeScenes(node).length ? nodeScenes(node) : node.endingNote ? [node.endingNote] : [];
      scenes.slice(0, 3).forEach((scene, index) => {
        cards.push({
          id: `scene-${node.chapterIndex}-${index}`,
          scene,
          chapterIndex: node.chapterIndex,
          highlighted: highlightCharacters.some((name) => nodeCharacters(node).includes(name))
            || highlightClues.some((clue) => nodeClues(node).includes(clue)),
          dimmed: activeHighlight && !highlightCharacters.some((name) => nodeCharacters(node).includes(name))
            && !highlightClues.some((clue) => nodeClues(node).includes(clue)),
        });
      });
    }
    return cards;
  }, [sorted, highlightCharacters, highlightClues, activeHighlight]);

  const characterCards = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const node of sorted) {
      for (const name of nodeCharacters(node)) {
        const list = map.get(name) ?? [];
        list.push(node.chapterIndex);
        map.set(name, list);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN')).map(([name, chapters]) => ({
      id: `character-${name}`,
      name,
      chapters,
      highlighted: highlightCharacters.includes(name),
      dimmed: activeHighlight && !highlightCharacters.includes(name),
    }));
  }, [sorted, highlightCharacters, activeHighlight]);

  const clueCards = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const node of sorted) {
      for (const clue of nodeClues(node)) {
        const list = map.get(clue) ?? [];
        list.push(node.chapterIndex);
        map.set(clue, list);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN')).map(([clue, chapters]) => ({
      id: `clue-${clue}`,
      clue,
      chapters,
      highlighted: highlightClues.includes(clue),
      dimmed: activeHighlight && !highlightClues.includes(clue),
    }));
  }, [sorted, highlightClues, activeHighlight]);

  const flowNodes = useMemo<Node[]>(() => {
    const lanes: Node[] = (Object.keys(LANES) as Array<keyof typeof LANES>).map((key) => ({
      id: `lane-${key}`,
      type: 'lane',
      position: { x: LANES[key].x, y: 20 },
      data: { ...LANES[key] },
      draggable: false,
      selectable: false,
      connectable: false,
      zIndex: 0,
    }));

    const chapters: Node[] = sorted.map((story) => {
      const chars = nodeCharacters(story);
      const clues = nodeClues(story);
      const hit = (!highlightCharacters.length || highlightCharacters.some((name) => chars.includes(name)))
        && (!highlightClues.length || highlightClues.some((clue) => clues.includes(clue)));
      return {
        id: String(story.chapterIndex),
        type: 'story',
        position: positions[String(story.chapterIndex)] ?? { x: LANES.chapter.x, y: chapterYs.get(story.chapterIndex) ?? 100 },
        data: { story, highlighted: activeHighlight && hit, dimmed: activeHighlight && !hit },
        selected: selectedChapter === story.chapterIndex,
      } as Node<StoryNodeData>;
    });

    const scenes: Node[] = sceneCards.map((card, index) => {
      const chapterY = positions[String(card.chapterIndex)]?.y
        ?? chapterYs.get(card.chapterIndex)
        ?? 100;
      const sibling = sceneCards.slice(0, index).filter((item) => item.chapterIndex === card.chapterIndex).length;
      return {
        id: card.id,
        type: 'scene',
        position: { x: LANES.scene.x, y: chapterY + sibling * 54 },
        data: card,
        draggable: false,
        selectable: false,
        zIndex: 1,
      };
    });

    const characters: Node[] = characterCards.map((card, index) => ({
      id: card.id,
      type: 'character',
      position: { x: LANES.character.x, y: 100 + index * 66 },
      data: card,
      draggable: false,
      selectable: false,
      zIndex: 1,
    }));

    const clues: Node[] = clueCards.map((card, index) => ({
      id: card.id,
      type: 'clue',
      position: { x: LANES.clue.x, y: 100 + index * 72 },
      data: card,
      draggable: false,
      selectable: false,
      zIndex: 1,
    }));

    return [...lanes, ...scenes, ...characters, ...clues, ...chapters];
  }, [sorted, positions, chapterYs, sceneCards, characterCards, clueCards, selectedChapter, highlightCharacters, highlightClues, activeHighlight]);

  const flowEdges = useMemo<Edge[]>(() => {
    const visible = new Set(sorted.map((node) => String(node.chapterIndex)));
    const manual: Edge[] = manualEdges
      .filter((edge) => visible.has(String(edge.source)) && visible.has(String(edge.target)))
      .map((edge) => ({
        id: edge.id,
        source: String(edge.source),
        target: String(edge.target),
        label: edge.label || EDGE_LABEL[edge.type],
        data: { type: edge.type },
        animated: edge.type === 'foreshadow',
        style: { stroke: EDGE_COLOR[edge.type], strokeWidth: edge.type === 'causal' ? 2 : 1.5 },
        labelStyle: { fontSize: 10, fill: EDGE_COLOR[edge.type] },
        labelBgStyle: { fill: '#fffdf8', fillOpacity: 0.85 },
        markerEnd: { type: 'arrowclosed' as const, color: EDGE_COLOR[edge.type] },
      }));

    const auto = showTime
      ? defaultTimeEdges(sorted, manualEdges).map((edge) => ({
        id: edge.id,
        source: String(edge.source),
        target: String(edge.target),
        style: { stroke: EDGE_COLOR.time, strokeWidth: 1, strokeDasharray: '5 4', opacity: 0.55 },
        deletable: false,
        selectable: false,
        markerEnd: { type: 'arrowclosed' as const, color: EDGE_COLOR.time },
      }))
      : [];

    const associations: Edge[] = showAssociations
      ? [
        ...sceneCards.map((card) => ({
          id: `link-${card.id}`,
          source: String(card.chapterIndex),
          target: card.id,
          style: { stroke: '#0369a188', strokeWidth: 1, strokeDasharray: '2 3' },
          selectable: false,
          deletable: false,
        })),
        ...characterCards.flatMap((card) => card.chapters.map((chapter) => ({
          id: `link-character-${card.name}-${chapter}`,
          source: String(chapter),
          target: card.id,
          style: { stroke: '#0f766e66', strokeWidth: 1, strokeDasharray: '2 3' },
          selectable: false,
          deletable: false,
        }))),
        ...clueCards.flatMap((card) => card.chapters.map((chapter) => ({
          id: `link-clue-${card.clue}-${chapter}`,
          source: String(chapter),
          target: card.id,
          style: { stroke: '#b4530966', strokeWidth: 1, strokeDasharray: '2 3' },
          selectable: false,
          deletable: false,
        }))),
      ]
      : [];

    return [...auto, ...associations, ...manual];
  }, [manualEdges, sorted, showTime, showAssociations, sceneCards, characterCards, clueCards]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.12, duration: 300, nodes: flowNodes });
    }, 30);
    return () => window.clearTimeout(timer);
    // fitKey 变化才重新适配，拖拽/选择不打断视口
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  const nodeTypes = useMemo(() => ({
    story: StoryNodeCard,
    scene: SceneNodeCard,
    character: CharacterNodeCard,
    clue: ClueNodeCard,
    lane: LaneNode,
  }), []);

  return (
    <ReactFlow
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      onNodeClick={(_, node) => {
        if (node.type === 'story') onSelect(Number(node.id));
        else if (node.type === 'scene') onSelect((node.data as SceneNodeData).chapterIndex);
        else if (node.type === 'character') onEntityClick?.('character', (node.data as CharacterNodeData).name);
        else if (node.type === 'clue') onEntityClick?.('clue', (node.data as ClueNodeData).clue);
      }}
      onPaneClick={() => onSelect(null)}
      onNodeDragStop={(_, node) => {
        if (node.type === 'story') onDragStop(Number(node.id), node.position.x, node.position.y);
      }}
      onConnect={(connection: Connection) => {
        if (!connection.source || !connection.target) return;
        onConnect(Number(connection.source), Number(connection.target), edgeType);
      }}
      onEdgesDelete={(deleted) => {
        for (const edge of deleted) {
          if (edge.deletable !== false) onDeleteEdge(edge.id);
        }
      }}
      onlyRenderVisibleElements
      minZoom={0.06}
      maxZoom={1.8}
      defaultEdgeOptions={{ type: 'smoothstep' }}
      proOptions={{ hideAttribution: true }}
      className="h-full w-full"
    >
      <Background color="#d8d2c4" gap={24} size={1} />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        nodeColor={(node) => {
          if (node.type === 'scene') return '#0369a1';
          if (node.type === 'character') return '#0f766e';
          if (node.type === 'clue') return '#b45309';
          return STATUS_COLOR[(node.data as StoryNodeData).story?.status ?? 'planned'] ?? '#9ca3af';
        }}
        maskColor="rgba(250,247,240,0.7)"
        className="!bg-white/80"
      />
    </ReactFlow>
  );
}

export function StoryCanvas(props: StoryCanvasProps) {
  return (
    <ReactFlowProvider>
      <StoryFlow {...props} />
    </ReactFlowProvider>
  );
}
