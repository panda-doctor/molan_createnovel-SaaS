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
import { EDGE_COLOR, EDGE_LABEL, STATUS_COLOR, defaultTimeEdges, nodeCharacters, nodeClues } from '../../lib/storyGraph';
import { StoryNodeCard, type StoryNodeData } from './StoryNodeCard';

interface StoryCanvasProps {
  nodes: StoryNode[];
  positions: Record<string, { x: number; y: number }>;
  manualEdges: StoryEdge[];
  showTime: boolean;
  selectedChapter: number | null;
  highlightCharacters: string[];
  highlightClues: string[];
  edgeType: StoryEdgeType;
  fitKey: string;
  onSelect: (chapter: number | null) => void;
  onDragStop: (chapter: number, x: number, y: number) => void;
  onConnect: (source: number, target: number, type: StoryEdgeType) => void;
  onDeleteEdge: (id: string) => void;
}

function StoryFlow({
  nodes, positions, manualEdges, showTime, selectedChapter, highlightCharacters, highlightClues,
  edgeType, fitKey, onSelect, onDragStop, onConnect, onDeleteEdge,
}: StoryCanvasProps) {
  const { fitView } = useReactFlow();
  const activeHighlight = highlightCharacters.length > 0 || highlightClues.length > 0;

  const flowNodes = useMemo<Node<StoryNodeData>[]>(() => nodes.map((story) => {
    const chars = nodeCharacters(story);
    const clues = nodeClues(story);
    const hit = (!highlightCharacters.length || highlightCharacters.some((name) => chars.includes(name)))
      && (!highlightClues.length || highlightClues.some((clue) => clues.includes(clue)));
    return {
      id: String(story.chapterIndex),
      type: 'story',
      position: positions[String(story.chapterIndex)] ?? { x: 0, y: 0 },
      data: { story, highlighted: activeHighlight && hit, dimmed: activeHighlight && !hit },
      selected: selectedChapter === story.chapterIndex,
    };
  }), [nodes, positions, selectedChapter, highlightCharacters, highlightClues, activeHighlight]);

  const flowEdges = useMemo<Edge[]>(() => {
    const manual: Edge[] = manualEdges.map((edge) => ({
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
      ? defaultTimeEdges(nodes, manualEdges).map((edge) => ({
        id: edge.id,
        source: String(edge.source),
        target: String(edge.target),
        style: { stroke: EDGE_COLOR.time, strokeWidth: 1, strokeDasharray: '5 4', opacity: 0.65 },
        deletable: false,
        selectable: false,
        markerEnd: { type: 'arrowclosed' as const, color: EDGE_COLOR.time },
      }))
      : [];
    return [...auto, ...manual];
  }, [manualEdges, nodes, showTime]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fitView({ padding: 0.16, duration: 300, nodes: flowNodes });
    }, 30);
    return () => window.clearTimeout(timer);
    // fitKey 变化才重新适配，拖拽/选择不打断视口
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  return (
    <ReactFlow
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={{ story: StoryNodeCard }}
      onNodeClick={(_, node) => onSelect(Number(node.id))}
      onPaneClick={() => onSelect(null)}
      onNodeDragStop={(_, node) => onDragStop(Number(node.id), node.position.x, node.position.y)}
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
      minZoom={0.08}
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
          const data = node.data as StoryNodeData;
          return STATUS_COLOR[data.story.status];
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
