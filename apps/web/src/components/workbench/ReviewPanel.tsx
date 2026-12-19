import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Pencil, RefreshCw, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import type { ChapterDetail, ReviewIssue } from '../../lib/types';
import { cn } from '../../lib/format';
import { api, errorText } from '../../lib/api';

/** 与服务端 zod 校验保持一致：摘要 1–600 字。 */
const SUMMARY_MAX = 600;

const SEVERITY_STYLE: Record<string, string> = {
  P0: 'border-brick/25 bg-brick/[0.07] text-brick',
  P1: 'border-clay/25 bg-clay/[0.07] text-clay',
  P2: 'border-ink/12 bg-ink/[0.03] text-ink-soft',
};

function IssueCard({ issue, onLocate }: { issue: ReviewIssue; onLocate?: () => void }) {
  return (
    <button
      onClick={onLocate}
      className={cn('w-full rounded-lg border p-2.5 text-left transition hover:shadow-xs', SEVERITY_STYLE[issue.severity] ?? SEVERITY_STYLE.P2)}
    >
      <div className="flex items-center gap-1.5">
        <span className="rounded px-1 py-px text-[10px] font-semibold">{issue.severity}</span>
        <span className="text-[11px] opacity-70">{issue.location ?? '全章'}</span>
      </div>
      <p className="mt-1 text-[12px] leading-relaxed text-ink">{issue.problem}</p>
      {issue.suggestion ? <p className="mt-1 text-[11px] leading-relaxed text-ink-soft">改法：{issue.suggestion}</p> : null}
    </button>
  );
}

export function ReviewPanel({
  chapter,
  summaryRefreshing = false,
  onRefreshSummary,
  onSaveSummary,
  onLocate,
}: {
  chapter: ChapterDetail;
  summaryRefreshing?: boolean;
  onRefreshSummary?: () => void;
  /** 人工编辑摘要；返回是否保存成功（失败时父组件已给出提示）。 */
  onSaveSummary?: (summary: string) => Promise<boolean>;
  onLocate: (text: string) => void;
}) {
  const [tab, setTab] = useState<'review' | 'metrics' | 'memory'>('review');
  const [feedback, setFeedback] = useState<'useful' | 'useless' | null>(null);
  const [feedbackError, setFeedbackError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [savingSummary, setSavingSummary] = useState(false);
  const [editError, setEditError] = useState('');
  const qc = chapter.qc;
  const review = chapter.review;

  // 切换章节时丢弃未保存的摘要编辑，避免把上一章的措辞写到下一章
  useEffect(() => {
    setEditing(false);
    setDraft('');
    setEditError('');
  }, [chapter.id]);

  const startEdit = () => {
    setDraft(chapter.summary);
    setEditError('');
    setEditing(true);
  };

  const submitSummary = async () => {
    const value = draft.trim();
    if (!value) { setEditError('摘要不能为空'); return; }
    if (value.length > SUMMARY_MAX) { setEditError(`摘要不超过 ${SUMMARY_MAX} 字`); return; }
    if (!onSaveSummary) return;
    setSavingSummary(true);
    setEditError('');
    const saved = await onSaveSummary(value);
    setSavingSummary(false);
    if (saved) {
      setEditing(false);
      setDraft('');
    } else {
      setEditError('保存失败，请稍后重试；若提示冲突请先载入最新版本');
    }
  };

  // 以本章 QC 报告记录的规则为准（生成时可能用第一人称画像；后来改画像再编辑时 QC 用书当前画像）
  const firstPerson = chapter.qc?.allowFirstPerson === true;
  const checks = useMemo(() => [
    { label: '字数', value: `${qc?.wordCount ?? chapter.wordCount}`, pass: (qc?.wordCount ?? 0) >= 1800 && (qc?.wordCount ?? 0) <= 2800, rule: '1800–2800' },
    { label: 'AI 套话', value: String(qc?.aiCount ?? 0), pass: (qc?.aiCount ?? 0) <= 3, rule: '≤ 3' },
    { label: '禁意象', value: String(qc?.imageCount ?? 0), pass: (qc?.imageCount ?? 0) === 0, rule: '= 0' },
    { label: '引号外我', value: String(qc?.outsideQuoteCount ?? 0), pass: firstPerson || (qc?.outsideQuoteCount ?? 0) === 0, rule: firstPerson ? '第一人称允许' : '= 0' },
  ], [qc, chapter.wordCount, firstPerson]);

  const dimensions = Object.entries(review?.dimensions ?? {});
  const genreReview = review?.genreReview ?? null;

  const sendFeedback = async (value: 'useful' | 'useless') => {
    setFeedbackError('');
    try {
      await api.feedback(chapter.id, value);
      setFeedback(value);
    } catch (caught) {
      setFeedbackError(errorText(caught, '反馈提交失败，请稍后重试'));
    }
  };

  return (
    <aside className="flex h-full w-full shrink-0 flex-col border-l border-ink/8 bg-white/60 lg:w-[380px]">
      <div className="flex items-center gap-1 border-b border-ink/8 px-3 py-2">
        {[
          { id: 'review' as const, label: '审稿' },
          { id: 'metrics' as const, label: '指标' },
          { id: 'memory' as const, label: '记忆' },
        ].map((item) => (
          <button
            key={item.id}
            onClick={() => setTab(item.id)}
            className={cn(
              'rounded-lg px-2.5 py-1.5 text-[12px] transition',
              tab === item.id ? 'bg-teal-600/8 font-medium text-teal-800' : 'text-ink-faint hover:text-ink',
            )}
          >
            {item.label}
          </button>
        ))}
        <span className="ml-auto text-[11px] text-ink-faint">
          {chapter.rounds > 1 ? `${chapter.rounds} 轮生成` : '一次成稿'}
        </span>
      </div>

      <div className="flex-1 overflow-auto px-4 py-4">
        {tab === 'review' ? (
          <>
            <div className="flex items-center justify-between">
              <p className="label">质量门</p>
              <span
                className={cn(
                  'chip',
                  qc?.hard ? 'border-brick/25 bg-brick/[0.07] text-brick' : 'border-moss/25 bg-moss/10 text-moss',
                )}
              >
                {qc?.hard ? <X size={12} /> : <Check size={12} />}
                {qc?.hard ? '未通过' : '通过'}
              </span>
            </div>

            <ul className="mt-3 divide-y divide-ink/6 rounded-xl border border-ink/8 bg-white/70 px-3">
              {checks.map((check) => (
                <li key={check.label} className="flex items-center gap-2 py-2">
                  <span className={cn('grid h-4 w-4 place-items-center rounded-full', check.pass ? 'bg-moss/12 text-moss' : 'bg-brick/12 text-brick')}>
                    {check.pass ? <Check size={10} /> : <X size={10} />}
                  </span>
                  <span className="text-[12px] text-ink-soft">{check.label}</span>
                  <span className="ml-auto text-[12px] font-medium tabular-nums">{check.value}</span>
                  <span className="w-16 text-right text-[10.5px] text-ink-faint">{check.rule}</span>
                </li>
              ))}
            </ul>

            {qc?.details?.length ? (
              <div className="mt-2 space-y-1">
                {qc.details.slice(0, 4).map((detail) => (
                  <p key={`${detail.type}-${detail.word}`} className="text-[11px] leading-relaxed text-brick/80">
                    {detail.type}「{detail.word}」×{detail.count}
                    {detail.samples[0] ? ` · ${detail.samples[0].slice(0, 28)}…` : ''}
                  </p>
                ))}
              </div>
            ) : null}

            <div className="mt-5 flex items-center justify-between">
              <p className="label">审稿结论</p>
              <span className={cn('text-[11.5px]', review?.verdict === 'pass' ? 'text-moss' : 'text-clay')}>
                {review?.verdict === 'pass' ? '可交付' : review?.verdict ? '建议重写' : '无报告'}
              </span>
            </div>
            {review?.overall ? (
              <p className="mt-2 rounded-lg bg-paper-warm/70 px-3 py-2 text-[12px] leading-relaxed text-ink-soft">{review.overall}</p>
            ) : null}

            {chapter.reviewNote ? (
              <div className="mt-2 rounded-lg border border-clay/25 bg-clay/[0.06] px-3 py-2 text-[12px] leading-relaxed text-clay">
                <span className="font-medium">打回原因：</span>
                {chapter.reviewNote}
              </div>
            ) : null}

            <div className="mt-3 space-y-2">
              {(review?.issues ?? []).map((issue, index) => (
                <IssueCard key={`${issue.severity}-${index}`} issue={issue} onLocate={() => issue.location && onLocate(issue.location)} />
              ))}
              {!review?.issues?.length ? (
                <p className="rounded-lg border border-dashed border-ink/12 px-3 py-4 text-center text-[11.5px] text-ink-faint">
                  审稿未提出阻断问题
                </p>
              ) : null}
            </div>

            {dimensions.length ? (
              <div className="mt-5">
                <p className="label">维度评分</p>
                <div className="mt-2.5 space-y-2">
                  {dimensions.map(([name, value]) => (
                    <div key={name} className="flex items-center gap-2.5">
                      <span className="w-14 text-[11.5px] text-ink-soft">{name}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink/6">
                        <div className="h-full rounded-full bg-teal-500" style={{ width: `${Number(value) * 10}%` }} />
                      </div>
                      <span className="w-4 text-right text-[11px] tabular-nums text-ink-faint">{value}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {genreReview ? (
              <div className="mt-5">
                <p className="label">题材专项评分</p>
                <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px] text-ink-soft">
                  <span>题材匹配 <b className="text-ink">{Math.round(genreReview.genreMatchScore)}</b></span>
                  <span>风格一致 <b className="text-ink">{Math.round(genreReview.styleConsistencyScore)}</b></span>
                  <span>叙事质量 <b className="text-ink">{Math.round(genreReview.narrativeScore)}</b></span>
                  <span>追读意愿 <b className="text-ink">{Math.round(genreReview.readerEngagementScore)}</b></span>
                </div>
                {genreReview.dimensions.length ? (
                  <div className="mt-2.5 space-y-1.5">
                    {genreReview.dimensions.filter((item) => item.weight > 0).map((item) => (
                      <div key={item.key} className="flex items-center gap-2">
                        <span className="w-20 truncate text-[11px] text-ink-soft" title={item.reason}>{item.key}</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink/6">
                          <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.min(100, (item.score / 5) * 100)}%` }} />
                        </div>
                        <span className="w-8 text-right text-[10.5px] tabular-nums text-ink-faint">{item.score}/5</span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {genreReview.genreIssues.length ? (
                  <div className="mt-2 space-y-1.5">
                    {genreReview.genreIssues.slice(0, 4).map((issue, index) => (
                      <p key={`${issue.category}-${index}`} className="rounded-lg border border-clay/20 bg-clay/[0.05] px-2.5 py-1.5 text-[11px] leading-relaxed text-ink-soft">
                        <span className="font-medium text-clay">{issue.category}</span>：{issue.description}
                      </p>
                    ))}
                  </div>
                ) : null}
                <p className="mt-1.5 text-[10.5px] text-ink-faint">题材专项评分仅作参考，不直接触发自动重写。</p>
              </div>
            ) : null}

            <div className="mt-6 border-t border-ink/8 pt-4">
              <p className="text-[11.5px] text-ink-faint">这一章对你有用吗？</p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => void sendFeedback('useful')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] transition',
                    feedback === 'useful' ? 'border-moss/30 bg-moss/10 text-moss' : 'border-ink/10 text-ink-soft hover:border-ink/20',
                  )}
                >
                  <ThumbsUp size={12} /> 有用
                </button>
                <button
                  onClick={() => void sendFeedback('useless')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] transition',
                    feedback === 'useless' ? 'border-brick/30 bg-brick/10 text-brick' : 'border-ink/10 text-ink-soft hover:border-ink/20',
                  )}
                >
                  <ThumbsDown size={12} /> 需要改
                </button>
              </div>
              {feedbackError ? <p className="mt-2 text-[11px] text-brick">{feedbackError}</p> : null}
            </div>
          </>
        ) : tab === 'metrics' ? (
          <div className="space-y-3">
            <p className="label">文本指标</p>
            {chapter.metrics ? (
              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: '字数', value: chapter.metrics.wordCount },
                  { label: '段落数', value: chapter.metrics.paragraphCount },
                  { label: '平均段长', value: chapter.metrics.avgParagraphLength },
                  { label: '平均句长', value: chapter.metrics.avgSentenceLength },
                  { label: '对话占比', value: `${chapter.metrics.dialogueRatio}%` },
                  { label: 'AI 词/千字', value: chapter.metrics.aiHitsPerThousand },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl border border-ink/8 bg-white/70 px-3 py-2.5">
                    <p className="text-[10.5px] text-ink-faint">{item.label}</p>
                    <p className="mt-1 font-serif text-[18px] leading-none">{item.value}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[12px] text-ink-faint">暂无指标</p>
            )}

            <div className="rounded-xl border border-ink/8 bg-white/70 p-3">
              <p className="text-[11px] text-ink-faint">结构信号</p>
              <ul className="mt-2 space-y-1.5 text-[12px] text-ink-soft">
                <li className="flex items-center gap-2">
                  <AlertTriangle size={12} className={chapter.metrics?.openingHook ? 'text-moss' : 'text-clay'} />
                  开篇钩子：{chapter.metrics?.openingHook ? '有' : '偏弱'}
                </li>
                <li className="flex items-center gap-2">
                  <AlertTriangle size={12} className={chapter.metrics?.endingHook ? 'text-moss' : 'text-clay'} />
                  章末钩子：{chapter.metrics?.endingHook ? '有' : '偏弱'}
                </li>
                <li className="flex items-center gap-2">
                  <AlertTriangle size={12} className="text-ink-faint" />
                  内心戏 {chapter.metrics?.innerMonologueHits ?? 0} 处 · 外貌描写 {chapter.metrics?.appearanceHits ?? 0} 段
                </li>
              </ul>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="label">章节记忆</p>
              <span
                className={cn(
                  'chip',
                  chapter.summaryStale
                    ? 'border-clay/25 bg-clay/[0.07] text-clay'
                    : 'border-moss/25 bg-moss/10 text-moss',
                )}
              >
                {chapter.summaryStale ? '待更新' : '已同步'}
              </span>
            </div>
            <p className="whitespace-pre-wrap rounded-xl border border-ink/8 bg-white/70 px-3 py-3 text-[12px] leading-relaxed text-ink-soft">
              {chapter.summary || '暂无摘要。首次生成或手动刷新后会写入。'}
            </p>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              这段摘要会注入后续 3 章的提示词。人工改稿后系统自动重算；措辞不对可直接编辑。
            </p>

            {editing ? (
              <>
                <textarea
                  value={draft}
                  onChange={(event) => { setDraft(event.target.value); setEditError(''); }}
                  aria-label="编辑章节摘要"
                  className="min-h-[160px] w-full resize-y rounded-xl border border-teal-600/30 bg-white px-3 py-3 text-[12px] leading-relaxed text-ink outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-500/35"
                />
                <div className="flex items-center justify-between text-[11px]">
                  <span className={cn('tabular-nums', draft.trim().length > SUMMARY_MAX ? 'text-brick' : 'text-ink-faint')}>
                    {draft.trim().length} / {SUMMARY_MAX}
                  </span>
                  <span className="text-ink-faint">保存后立即用于后续章节</span>
                </div>
                {editError ? <p className="text-[11px] text-brick">{editError}</p> : null}
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => void submitSummary()}
                    disabled={savingSummary || !draft.trim() || draft.trim().length > SUMMARY_MAX}
                    className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-teal-600 text-[12px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
                  >
                    {savingSummary ? '保存中' : '保存摘要'}
                  </button>
                  <button
                    onClick={() => { setEditing(false); setDraft(''); setEditError(''); }}
                    disabled={savingSummary}
                    className="inline-flex h-8 items-center justify-center rounded-lg border border-ink/12 bg-white/70 px-3 text-[12px] text-ink-soft transition hover:border-ink/20 disabled:opacity-50"
                  >
                    取消
                  </button>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  onClick={startEdit}
                  disabled={!onSaveSummary}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 text-[12px] text-ink-soft transition hover:border-teal-500/40 disabled:opacity-50"
                >
                  <Pencil size={12} /> 编辑摘要
                </button>
                <button
                  onClick={onRefreshSummary}
                  disabled={summaryRefreshing || !onRefreshSummary}
                  className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-ink/12 bg-white/70 text-[12px] text-ink-soft transition hover:border-teal-500/40 disabled:opacity-50"
                >
                  <RefreshCw size={12} className={summaryRefreshing ? 'animate-spin' : ''} />
                  {summaryRefreshing ? '重算中' : '刷新记忆'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
