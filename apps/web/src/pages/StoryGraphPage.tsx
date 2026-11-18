import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Download, Image as ImageIcon, List, Loader2, Network, Sparkles, Table2, GitBranch, SlidersHorizontal,
} from 'lucide-react';
import { toPng } from 'html-to-image';
import { ApiError, api } from '../lib/api';
import type { ChapterStatus, StoryCheckResponse, StoryEdge, StoryEdgeType } from '../lib/types';
import {
  DEFAULT_FILTERS, EDGE_LABEL, STATUS_LABEL, computeStats, downloadText,
  filterNodes, safeFilename, storyCsv,
} from '../lib/storyGraph';
import { PageError, PageLoading } from '../components/ui/PageState';
import { Modal } from '../components/ui/Modal';
import { StoryCanvas } from '../components/story/StoryCanvas';
import { StoryDetailPanel } from '../components/story/StoryDetailPanel';
import { StoryListView, StorySwimlaneView, StoryTimelineView } from '../components/story/StoryViews';

type View = 'canvas' | 'list' | 'timeline' | 'swimlane';

const VIEWS: Array<{ id: View; label: string; icon: typeof Network }> = [
  { id: 'canvas', label: '导图', icon: Network },
  { id: 'list', label: '列表', icon: List },
  { id: 'timeline', label: '时间线', icon: GitBranch },
  { id: 'swimlane', label: '泳道', icon: Table2 },
];

const selectClass = 'h-8 w-full rounded-lg border border-ink/12 bg-white px-2 text-[12px] outline-none focus:border-teal-500/50';

function asView(value: string | null): View {
  return value === 'list' || value === 'timeline' || value === 'swimlane' ? value : 'canvas';
}

export default function StoryGraphPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.storyGraph>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<View>(() => asView(params.get('view')));
  const [filters, setFilters] = useState(() => ({
    ...DEFAULT_FILTERS,
    volumeIndex: params.get('volume') === 'all' ? 'all' as const : Number(params.get('volume')) || 1,
  }));
  const [manualEdges, setManualEdges] = useState<StoryEdge[]>([]);
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null);
  const [expandedVolumes, setExpandedVolumes] = useState<number[]>([]);
  const [chapterLimit, setChapterLimit] = useState<number | 'all'>(6);
  const [showStoryEdges, setShowStoryEdges] = useState(false);
  const [edgeType, setEdgeType] = useState<StoryEdgeType>('causal');
  const [highlightCharacters, setHighlightCharacters] = useState<string[]>([]);
  const [highlightClues, setHighlightClues] = useState<string[]>([]);
  const [checkOpen, setCheckOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<StoryCheckResponse | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const positionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const edgesRef = useRef<StoryEdge[]>([]);
  const paramsRef = useRef(params);

  useEffect(() => { paramsRef.current = params; }, [params]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api.storyGraph(id);
      setData(result);
      edgesRef.current = result.graph.edges;
      positionsRef.current = result.graph.positions;
      setManualEdges(result.graph.edges);
      const requested = paramsRef.current.get('volume');
      const nextVolume = requested === 'all'
        ? 'all'
        : Number(requested) || result.volumes[0]?.volumeIndex || 'all';
      setFilters((prev) => ({ ...prev, volumeIndex: nextVolume }));
      setExpandedVolumes(nextVolume === 'all' ? [] : [nextVolume]);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '故事进度加载失败');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  const updateParams = (nextView: View, nextVolume: number | 'all') => {
    const next = new URLSearchParams(params);
    next.set('view', nextView);
    next.set('volume', String(nextVolume));
    setParams(next, { replace: true });
  };

  const persistEdges = useCallback((nextEdges: StoryEdge[]) => {
    setSaving(true);
    setActionError('');
    void api.saveStoryGraph(id, { version: 1, positions: positionsRef.current, edges: nextEdges })
      .then((result) => {
        edgesRef.current = result.graph.edges;
        setManualEdges(result.graph.edges);
      })
      .catch((caught) => {
        setActionError(caught instanceof ApiError ? caught.message : '剧情线保存失败，请重试');
      })
      .finally(() => setSaving(false));
  }, [id]);

  const filteredNodes = useMemo(
    () => (data ? filterNodes(data.nodes, filters) : []),
    [data, filters],
  );
  const stats = useMemo(() => computeStats(filteredNodes), [filteredNodes]);
  const selectedNode = data?.nodes.find((node) => node.chapterIndex === selectedChapter) ?? null;
  const volumeTitles = useMemo(
    () => new Map((data?.volumes ?? []).map((volume) => [volume.volumeIndex, volume.title])),
    [data],
  );
  const characterOptions = useMemo(
    () => [...new Set((data?.nodes ?? []).flatMap((node) => node.characters?.length ? node.characters : node.relationship?.characters ?? []))].sort(),
    [data],
  );
  const clueOptions = useMemo(
    () => [...new Set((data?.nodes ?? []).flatMap((node) => node.clues ?? []))].sort(),
    [data],
  );

  const setVolume = (next: number | 'all') => {
    setFilters((prev) => ({ ...prev, volumeIndex: next }));
    setExpandedVolumes(next === 'all' ? [] : [next]);
    updateParams(view, next);
  };

  const setCurrentView = (next: View) => {
    setView(next);
    updateParams(next, filters.volumeIndex);
  };

  const toggleVolume = (volumeIndex: number) => {
    setExpandedVolumes((prev) => prev.includes(volumeIndex)
      ? prev.filter((item) => item !== volumeIndex)
      : [...prev, volumeIndex].slice(0, 3));
  };

  const expandAll = () => {
    const visible = [...new Set(filteredNodes.map((node) => node.volumeIndex))];
    if (visible.length > 3) setActionError('最多同时展开 3 卷；请先用左侧卷筛选缩小范围');
    setExpandedVolumes(visible.slice(0, 3));
  };

  const onConnect = (source: number, target: number, type: StoryEdgeType) => {
    if (source === target) return;
    if (edgesRef.current.some((edge) => edge.source === source && edge.target === target && edge.type === type)) {
      setActionError('这条剧情线已经存在');
      return;
    }
    const edge: StoryEdge = {
      id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `e-${Date.now()}`,
      source,
      target,
      type,
    };
    const next = [...edgesRef.current, edge];
    edgesRef.current = next;
    setManualEdges(next);
    persistEdges(next);
  };

  const deleteEdge = (edgeId: string) => {
    const next = edgesRef.current.filter((edge) => edge.id !== edgeId);
    edgesRef.current = next;
    setManualEdges(next);
    persistEdges(next);
  };

  const exportImage = async () => {
    if (!canvasRef.current) return;
    setActionError('');
    try {
      const url = await toPng(canvasRef.current, { backgroundColor: '#faf7f0', pixelRatio: 2, cacheBust: true });
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${safeFilename(data?.book.title ?? '书籍')}-故事进度-${new Date().toISOString().slice(0, 10)}.png`;
      anchor.click();
    } catch {
      setActionError('图片导出失败，请重试或改用进度表');
    }
  };

  const runCheck = async () => {
    setChecking(true);
    setCheck(null);
    setCheckOpen(true);
    try {
      setCheck(await api.checkStoryGraph(id, filters.volumeIndex === 'all' ? undefined : filters.volumeIndex));
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : '结构检查失败');
      setCheckOpen(false);
    } finally {
      setChecking(false);
    }
  };

  if (loading) return <PageLoading label="正在整理故事进度" />;
  if (error || !data) {
    return <PageError title="故事进度加载失败" message={error || '没有数据'} onRetry={() => void load()} backTo={`/app/books/${id}`} backLabel="返回书籍" />;
  }

  const total = data.book.totalChapters;
  const generated = data.stats.generated;
  const percent = total ? Math.round((generated / total) * 100) : 0;

  return (
    <div className="mx-auto max-w-[1500px] px-5 py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to={`/app/books/${id}`} className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft hover:text-ink">
            <ArrowLeft size={13} /> 返回书籍
          </Link>
          <h1 className="mt-1.5 font-serif text-[25px] leading-tight">故事进度</h1>
          <p className="mt-0.5 text-[11.5px] text-ink-faint">{data.book.title} · 思维导图按卷/章展开</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-ink/10 bg-white p-0.5">
            {VIEWS.map(({ id: viewId, label, icon: Icon }) => (
              <button
                key={viewId}
                onClick={() => setCurrentView(viewId)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] px-2.5 text-[12px] ${view === viewId ? 'bg-teal-600 text-white' : 'text-ink-soft hover:bg-ink/5'}`}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
          <button onClick={() => void runCheck()} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-teal-600/25 bg-teal-600/5 px-3 text-[12.5px] text-teal-800 hover:bg-teal-600/10">
            <Sparkles size={14} /> AI 结构检查
          </button>
          <button onClick={() => void exportImage()} className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white px-3 text-[12.5px] text-ink-soft hover:border-teal-500/40">
            <ImageIcon size={14} /> 导出图片
          </button>
          <button
            onClick={() => downloadText(`${safeFilename(data.book.title)}-故事进度-${new Date().toISOString().slice(0, 10)}.csv`, storyCsv(filteredNodes, data.book.title))}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white px-3 text-[12.5px] text-ink-soft hover:border-teal-500/40"
          >
            <Download size={14} /> 进度表
          </button>
        </div>
      </div>

      <section className="mt-4 rounded-2xl border border-ink/8 bg-white/65 px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11.5px]">
          <span className="font-medium text-ink">已生成 {generated} / {total}</span>
          <span className="text-ink-faint">待复审 {data.stats.needsReview}</span>
          <span className="text-ink-faint">已通过 {data.stats.approved}</span>
          <span className="text-ink-faint">计划中 {data.stats.planned}</span>
          <span className="ml-auto tabular-nums text-ink-faint">{percent}%</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/6">
          <div className="h-full rounded-full bg-teal-600 transition-all" style={{ width: `${percent}%` }} />
        </div>
      </section>

      {actionError ? <p className="mt-3 rounded-xl border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{actionError}</p> : null}

      <div className="mt-4 flex flex-col gap-4 xl:flex-row">
        <aside className="w-full shrink-0 space-y-3 xl:w-[220px]">
          <div className="surface p-3.5">
            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-ink-faint"><SlidersHorizontal size={12} /> 筛选与高亮</p>
            <div className="space-y-2">
              <select value={String(filters.volumeIndex)} onChange={(event) => setVolume(event.target.value === 'all' ? 'all' : Number(event.target.value))} className={selectClass}>
                <option value="all">全部卷</option>
                {data.volumes.map((volume) => <option key={volume.volumeIndex} value={volume.volumeIndex}>第 {volume.volumeIndex} 卷 · {volume.title || '未命名'}</option>)}
              </select>
              <select value={filters.status} onChange={(event) => setFilters((prev) => ({ ...prev, status: event.target.value as ChapterStatus | 'all' }))} className={selectClass}>
                <option value="all">全部状态</option>
                {(Object.keys(STATUS_LABEL) as ChapterStatus[]).map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
              </select>
              <select value={filters.hook} onChange={(event) => setFilters((prev) => ({ ...prev, hook: event.target.value as typeof prev.hook }))} className={selectClass}>
                <option value="all">全部钩子</option>
                <option value="none">无钩子</option>
                <option value="light">轻伏笔</option>
                <option value="strong">强悬念</option>
              </select>
              <select value={filters.character} onChange={(event) => setFilters((prev) => ({ ...prev, character: event.target.value }))} className={selectClass}>
                <option value="">全部人物</option>
                {characterOptions.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              <select value={filters.clue} onChange={(event) => setFilters((prev) => ({ ...prev, clue: event.target.value }))} className={selectClass}>
                <option value="">全部线索</option>
                {clueOptions.map((clue) => <option key={clue} value={clue}>{clue}</option>)}
              </select>
              <input value={filters.q} onChange={(event) => setFilters((prev) => ({ ...prev, q: event.target.value }))} placeholder="搜索章节/目标/人物" className={selectClass} />
              <button onClick={() => setFilters({ ...DEFAULT_FILTERS, volumeIndex: filters.volumeIndex })} className="h-7 w-full rounded-lg text-[11px] text-ink-faint hover:bg-ink/5">重置筛选</button>
            </div>
          </div>

          <div className="surface p-3.5 text-[11.5px]">
            <p className="mb-2 text-[11px] font-medium text-ink-faint">导图</p>
            <button onClick={expandAll} className="h-7 w-full rounded-lg border border-ink/10 bg-white text-[11.5px] text-ink-soft hover:border-teal-500/40">展开当前范围（最多 3 卷）</button>
            <label className="mt-2 block text-[10.5px] text-ink-faint">
              每卷先显示
              <select value={String(chapterLimit)} onChange={(event) => setChapterLimit(event.target.value === 'all' ? 'all' : Number(event.target.value))} className={`${selectClass} mt-1`}>
                <option value="6">6 章</option>
                <option value="10">10 章</option>
                <option value="all">全部章节</option>
              </select>
            </label>
            <label className="mt-2 flex items-center gap-1.5 text-ink-soft">
              <input type="checkbox" checked={showStoryEdges} onChange={(event) => setShowStoryEdges(event.target.checked)} /> 显示剧情线
            </label>
            {showStoryEdges ? (
              <select value={edgeType} onChange={(event) => setEdgeType(event.target.value as StoryEdgeType)} className={`${selectClass} mt-1.5`}>
                {(Object.keys(EDGE_LABEL) as StoryEdgeType[]).map((type) => <option key={type} value={type}>{EDGE_LABEL[type]}线</option>)}
              </select>
            ) : null}
            <p className="mt-2 text-[10.5px] leading-relaxed text-ink-faint">点卷展开/收起；每卷章节横向排列，拖动平移查看后续车厢。{saving ? '保存中…' : ''}</p>
          </div>

          <div className="surface p-3.5 text-[11px] text-ink-faint">
            <p className="mb-1.5 font-medium text-ink-faint">当前筛选</p>
            <p>{stats.total} 章 · {stats.generated} 已生成 · {stats.needsReview} 待复审</p>
            <p className="mt-1">{(stats.words / 10_000).toFixed(1)} 万字</p>
          </div>
        </aside>

        <main className="min-w-0 flex-1">
          {view === 'canvas' ? (
            <div ref={canvasRef} className="h-[calc(100vh-300px)] min-h-[560px] overflow-hidden rounded-2xl border border-ink/10 bg-[#faf7f0]">
              <StoryCanvas
                nodes={filteredNodes}
                manualEdges={manualEdges}
                expandedVolumes={expandedVolumes}
                selectedChapter={selectedChapter}
                highlightCharacters={highlightCharacters}
                highlightClues={highlightClues}
                showStoryEdges={showStoryEdges}
                edgeType={edgeType}
                bookTitle={data.book.title}
                totalChapters={total}
                generated={generated}
                volumeTitles={volumeTitles}
                chapterLimit={chapterLimit}
                fitKey={`${view}:${String(filters.volumeIndex)}:${expandedVolumes.join(',')}:${String(chapterLimit)}`}
                onSelect={setSelectedChapter}
                onToggleVolume={toggleVolume}
                onExpandChapters={() => setChapterLimit('all')}
                onConnect={onConnect}
                onDeleteEdge={deleteEdge}
              />
            </div>
          ) : view === 'list' ? (
            <StoryListView nodes={filteredNodes} onSelect={setSelectedChapter} />
          ) : view === 'timeline' ? (
            <StoryTimelineView nodes={filteredNodes} onSelect={setSelectedChapter} />
          ) : (
            <StorySwimlaneView nodes={filteredNodes} onSelect={setSelectedChapter} />
          )}

          <div className="mt-3 flex flex-wrap items-center gap-3 text-[10.5px] text-ink-faint">
            <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-[#9ca3af]" /> 计划中</span>
            <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-[#2f8f6b]" /> 已生成</span>
            <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-[#c98a2e]" /> 待复审</span>
            <span className="inline-flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-[#0f766e]" /> 已通过</span>
            <span>“同前”= 与上一章同款结尾或同类型钩子</span>
          </div>
        </main>

        {selectedNode ? (
          <StoryDetailPanel
            node={selectedNode}
            edges={manualEdges}
            onClose={() => setSelectedChapter(null)}
            onHighlightCharacter={(name) => setHighlightCharacters((prev) => prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name])}
            onHighlightClue={(clue) => setHighlightClues((prev) => prev.includes(clue) ? prev.filter((item) => item !== clue) : [...prev, clue])}
            onDeleteEdge={deleteEdge}
            onOpenChapter={(chapterId) => navigate(`/app/chapters/${chapterId}`)}
          />
        ) : null}
      </div>

      {highlightCharacters.length || highlightClues.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11.5px] text-ink-soft">
          <span>高亮：</span>
          {highlightCharacters.map((name) => <button key={name} onClick={() => setHighlightCharacters((prev) => prev.filter((item) => item !== name))} className="rounded-full bg-teal-600/10 px-2 py-0.5 text-teal-800">{name} ×</button>)}
          {highlightClues.map((clue) => <button key={clue} onClick={() => setHighlightClues((prev) => prev.filter((item) => item !== clue))} className="rounded-full bg-clay/10 px-2 py-0.5 text-clay">{clue} ×</button>)}
          <button onClick={() => { setHighlightCharacters([]); setHighlightClues([]); }} className="text-ink-faint hover:text-ink">清除高亮</button>
        </div>
      ) : null}

      <Modal open={checkOpen} onClose={() => setCheckOpen(false)} title="故事结构检查" subtitle={filters.volumeIndex === 'all' ? '全书范围' : `第 ${filters.volumeIndex} 卷`}>
        {checking ? (
          <div className="flex items-center gap-2 py-8 text-[13px] text-ink-faint"><Loader2 size={16} className="animate-spin" /> 正在检查节点与连线…</div>
        ) : check ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-xl bg-ink/[0.035] px-3 py-2 text-[12.5px]">
              <span>结构分 <strong className="text-[18px]">{check.score}</strong></span>
              <span className="text-[11px] text-ink-faint">{check.aiAvailable ? '规则 + AI' : '仅规则检查（无可用模型 Key）'}</span>
            </div>
            <p className="text-[12px] leading-relaxed text-ink-soft">{check.summary}</p>
            {check.issues.length ? check.issues.map((issue, index) => (
              <button
                key={`${issue.chapter}-${index}`}
                onClick={() => { if (issue.chapter) setSelectedChapter(issue.chapter); setCheckOpen(false); }}
                className="block w-full rounded-xl border border-ink/8 bg-white px-3 py-2 text-left hover:border-clay/30"
              >
                <span className={`mr-2 rounded px-1.5 py-0.5 text-[10px] ${issue.severity === 'P0' ? 'bg-brick/10 text-brick' : issue.severity === 'P1' ? 'bg-clay/10 text-clay' : 'bg-ink/5 text-ink-faint'}`}>{issue.severity}</span>
                {issue.chapter ? `第 ${issue.chapter} 章 · ` : ''}{issue.problem}
                <span className="mt-1 block text-[11px] text-ink-faint">{issue.suggestion}</span>
              </button>
            )) : <p className="text-[12px] text-teal-700">没有发现结构问题。</p>}
          </div>
        ) : <p className="py-6 text-[12.5px] text-ink-faint">检查结果为空</p>}
      </Modal>
    </div>
  );
}
