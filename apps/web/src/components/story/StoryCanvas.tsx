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
import { EDGE_COLOR, EDGE_LABEL, nodeCharacters, nodeClues } from '../../lib/storyGraph';
import { layoutMindmap } from '../../lib/mindmap';
import {
  MindChapterCard,
  MindMoreCard,
  MindRootCard,
  MindVolumeCard,
  type MindChapterData,
  type MindMoreData,
  type RootNodeData,
  type VolumeNodeData,
} from './MindmapNodes';

interface StoryCanvasProps {
  nodes: StoryNode[];
  manualEdges: StoryEdge[];
  expandedVolumes: number[];
  selectedChapter: number | null;
  highlightCharacters: string[];
  highlightClues: string[];
  showStoryEdges: boolean;
  edgeType: StoryEdgeType;
  bookTitle: string;
  totalChapters: number;
  generated: number;
  volumeTitles: Map<number, string>;
  chapterLimit: number | 'all';
  fitKey: string;
  onSelect: (chapter: number | null) => void;
  onToggleVolume: (volumeIndex: number) => void;
  onExpandChapters: (volumeIndex: number) => void;
  onConnect: (source: number, target: number, type: StoryEdgeType) => void;
  onDeleteEdge: (id: string) => void;
}

function MindmapFlow({
  nodes, manualEdges, expandedVolumes, selectedChapter, highlightCharacters, highlightClues,
  showStoryEdges, edgeType, bookTitle, totalChapters, generated, volumeTitles, chapterLimit, fitKey,
  onSelect, onToggleVolume, onExpandChapters, onConnect, onDeleteEdge,
}: StoryCanvasProps) {
  const { fitView } = useReactFlow();
  const expandedKey = expandedVolumes.slice().sort((a, b) => a - b).join(',');
  const layout = useMemo(
    () => layoutMindmap(nodes, { expandedVolumes: new Set(expandedVolumes), volumeTitles, chapterLimit }),
    // expandedKey 是稳定依赖，避免数组引用变化导致重排
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, expandedKey, volumeTitles, chapterLimit],
  );

  const flowNodes = useMemo<Node[]>(() => {
    const root: Node<RootNodeData> = {
      id: 'root',
      type: 'root',
      position: layout.root,
      data: { bookTitle, generated, total: totalChapters },
      draggable: false,
      selectable: false,
    };
    const volumeNodes: Node[] = layout.volumes.map((volume) => ({
      id: `volume-${volume.volumeIndex}`,
      type: 'volume',
      position: { x: volume.x, y: volume.y },
      data: {
        volumeIndex: volume.volumeIndex,
        title: volume.title,
        total: volume.total,
        counts: volume.counts,
        expanded: volume.expanded,
      } satisfies VolumeNodeData,
      draggable: false,
      selectable: false,
    }));
    const chapterNodes: Node[] = layout.volumes.flatMap((volume) => volume.chapters.map((chapter) => {
      const chars = nodeCharacters(chapter.node);
      const clues = nodeClues(chapter.node);
      const hit = (!highlightCharacters.length || highlightCharacters.some((name) => chars.includes(name)))
        && (!highlightClues.length || highlightClues.some((clue) => clues.includes(clue)));
      return {
        id: String(chapter.node.chapterIndex),
        type: 'chapter',
        position: { x: chapter.x, y: chapter.y },
        data: {
          node: chapter.node,
          repeatEnding: chapter.repeatEnding,
          repeatHook: chapter.repeatHook,
          highlighted: (highlightCharacters.length + highlightClues.length > 0) && hit,
          dimmed: (highlightCharacters.length + highlightClues.length > 0) && !hit,
        } satisfies MindChapterData,
        selected: selectedChapter === chapter.node.chapterIndex,
        draggable: false,
      };
    }));
    const moreNodes: Node[] = layout.more.map((item) => ({
      id: `more-${item.volumeIndex}`,
      type: 'more',
      position: { x: item.x, y: item.y },
      data: { volumeIndex: item.volumeIndex, hidden: item.hidden } satisfies MindMoreData,
      draggable: false,
      selectable: false,
    }));
    return [root, ...volumeNodes, ...moreNodes, ...chapterNodes];
  }, [layout, bookTitle, generated, totalChapters, selectedChapter, highlightCharacters, highlightClues]);

  const flowEdges = useMemo<Edge[]>(() => {
    const tree: Edge[] = layout.edges.map((edge) => {
      const chain = edge.id.startsWith('mind-chain-') || edge.id.startsWith('mind-more-');
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: chain ? 'straight' : 'default',
        style: chain
          ? { stroke: '#b9b2a4', strokeWidth: 2, opacity: 0.9 }
          : { stroke: '#c8c1b2', strokeWidth: 1.2, opacity: 0.75 },
        deletable: false,
        selectable: false,
      };
    });

    const visible = new Set(nodes.map((node) => String(node.chapterIndex)));
    const manual: Edge[] = showStoryEdges
      ? manualEdges
        .filter((edge) => visible.has(String(edge.source)) && visible.has(String(edge.target)))
        .map((edge) => ({
          id: edge.id,
          source: String(edge.source),
          target: String(edge.target),
          label: edge.label || EDGE_LABEL[edge.type],
          data: { type: edge.type },
          animated: edge.type === 'foreshadow',
          style: { stroke: EDGE_COLOR[edge.type], strokeWidth: edge.type === 'causal' ? 2 : 1.4, strokeDasharray: edge.type === 'time' ? '5 4' : undefined },
          labelStyle: { fontSize: 9.5, fill: EDGE_COLOR[edge.type] },
          labelBgStyle: { fill: '#fffdf8', fillOpacity: 0.88 },
          markerEnd: { type: 'arrowclosed' as const, color: EDGE_COLOR[edge.type] },
        }))
      : [];
    return [...tree, ...manual];
  }, [layout, manualEdges, nodes, showStoryEdges]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      // 横向车厢链会很长，不能 fit 全部章节；聚焦根节点 + 当前展开卷 + 前几节车厢
      const expanded = layout.volumes.filter((volume) => volume.expanded);
      const focusIds = new Set<string>(['root']);
      if (expanded.length) {
        const volume = expanded[0];
        focusIds.add(`volume-${volume.volumeIndex}`);
        for (const chapter of volume.chapters.slice(0, 4)) focusIds.add(String(chapter.node.chapterIndex));
      } else {
        for (const volume of layout.volumes) focusIds.add(`volume-${volume.volumeIndex}`);
      }
      void fitView({
        padding: 0.16,
        duration: 280,
        maxZoom: 1.05,
        nodes: flowNodes.filter((node) => focusIds.has(node.id)),
      });
    }, 30);
    return () => window.clearTimeout(timer);
    // 只随展开/折叠和卷筛选重新适配；选中/高亮不应重置视口
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, layout]);

  const nodeTypes = useMemo(() => ({
    root: MindRootCard,
    volume: MindVolumeCard,
    chapter: MindChapterCard,
    more: MindMoreCard,
  }), []);

  return (
    <ReactFlow
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      onNodeClick={(_, node) => {
        if (node.type === 'volume') onToggleVolume((node.data as VolumeNodeData).volumeIndex);
        else if (node.type === 'more') onExpandChapters((node.data as MindMoreData).volumeIndex);
        else if (node.type === 'chapter') onSelect(Number(node.id));
      }}
      onPaneClick={() => onSelect(null)}
      onConnect={(connection: Connection) => {
        if (!connection.source || !connection.target) return;
        if (!/^\d+$/.test(connection.source) || !/^\d+$/.test(connection.target)) return;
        onConnect(Number(connection.source), Number(connection.target), edgeType);
      }}
      onEdgesDelete={(deleted) => {
        for (const edge of deleted) {
          if (edge.deletable !== false) onDeleteEdge(edge.id);
        }
      }}
      nodesDraggable={false}
      nodesConnectable={showStoryEdges}
      onlyRenderVisibleElements
      minZoom={0.08}
      maxZoom={1.8}
      proOptions={{ hideAttribution: true }}
      className="h-full w-full"
    >
      <Background color="#e3ddd0" gap={26} size={1} />
      <Controls showInteractive={false} />
      <MiniMap
        pannable
        zoomable
        nodeColor={(node) => node.type === 'root' ? '#134e4a' : node.type === 'volume' ? '#7c8f86' : '#2f8f6b'}
        maskColor="rgba(250,247,240,0.78)"
        className="!bg-white/80"
      />
    </ReactFlow>
  );
}

export function StoryCanvas(props: StoryCanvasProps) {
  return (
    <ReactFlowProvider>
      <MindmapFlow {...props} />
    </ReactFlowProvider>
  );
}
