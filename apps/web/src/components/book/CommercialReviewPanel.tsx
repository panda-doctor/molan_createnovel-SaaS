import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Loader2, RefreshCw, Send } from 'lucide-react';
import { api } from '../../lib/api';
import type { CommercialReview, SubmissionRecord } from '../../lib/types';

const DIMENSION_LABEL: Record<string, string> = {
  market_position: '市场定位',
  opening_appeal: '开篇吸引力',
  core_setting: '核心设定',
  protagonist: '主角塑造',
  narrative_quality: '叙事质量',
  commercial_potential: '商业潜力',
  reading_experience: '阅读体验',
};

const SUBMISSION_STATUS: Record<string, string> = {
  pending: '待投稿', reviewing: '编辑审核中', rejected: '已拒签', signed: '已签约',
};

const CONTRACT_STATUS: Record<string, string> = {
  none: '未签约', reviewing: '洽谈中', signed: '已签约',
};

export function CommercialReviewPanel({ bookId }: { bookId: string }) {
  const [tab, setTab] = useState<'review' | 'submission'>('review');
  const [reviews, setReviews] = useState<CommercialReview[]>([]);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [reviewing, setReviewing] = useState(false);
  const [savingSubmission, setSavingSubmission] = useState(false);
  const [error, setError] = useState('');
  const [platform, setPlatform] = useState('');
  const [reviewStatus, setReviewStatus] = useState('pending');
  const [contractStatus, setContractStatus] = useState('none');
  const [editorScore, setEditorScore] = useState('');
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [reviewRes, submissionRes] = await Promise.all([
        api.commercialReviews(bookId),
        api.submissions(bookId),
      ]);
      setReviews(reviewRes.items);
      setSubmissions(submissionRes.items);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => { void load(); }, [load]);

  const runReview = async (): Promise<void> => {
    setReviewing(true);
    setError('');
    try {
      await api.createCommercialReview(bookId, 'opening');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '商业评价失败，请稍后重试');
    } finally {
      setReviewing(false);
    }
  };

  const addSubmission = async (): Promise<void> => {
    if (!platform.trim()) { setError('请填写投稿平台'); return; }
    const scoreText = editorScore.trim();
    const score = scoreText ? Number(scoreText) : undefined;
    if (score !== undefined && (!Number.isFinite(score) || score < 0 || score > 100)) {
      setError('编辑评分需为 0–100 的数字');
      return;
    }
    setSavingSubmission(true);
    setError('');
    try {
      await api.createSubmission(bookId, {
        platform: platform.trim(),
        reviewStatus,
        contractStatus,
        ...(score !== undefined ? { editorScore: score } : {}),
        ...(rejectReason.trim() ? { rejectReason: rejectReason.trim() } : {}),
      });
      setPlatform('');
      setEditorScore('');
      setRejectReason('');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存投稿记录失败');
    } finally {
      setSavingSubmission(false);
    }
  };

  const updateSubmission = async (item: SubmissionRecord, next: { reviewStatus?: string; contractStatus?: string }): Promise<void> => {
    setError('');
    try {
      await api.updateSubmission(bookId, item.id, next);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '更新投稿记录失败');
    }
  };

  const latest = reviews[0];

  return (
    <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <BarChart3 size={16} className="text-teal-700" />
          <h2 className="text-[14px] font-medium">商业质量与投稿</h2>
          <span className="chip border-ink/10 bg-paper text-ink-faint">辅助参考</span>
        </div>
        <div className="flex items-center gap-2">
          {(['review', 'submission'] as const).map((item) => (
            <button
              key={item}
              onClick={() => setTab(item)}
              className={tab === item
                ? 'rounded-lg bg-teal-600/8 px-2.5 py-1.5 text-[12px] font-medium text-teal-800'
                : 'rounded-lg px-2.5 py-1.5 text-[12px] text-ink-faint hover:text-ink'}
            >
              {item === 'review' ? '商业评价' : '投稿记录'}
            </button>
          ))}
          <button onClick={() => void load()} disabled={loading} className="rounded-lg p-1.5 text-ink-faint hover:bg-ink/5 hover:text-ink disabled:opacity-50" aria-label="刷新商业数据">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {error ? <p role="alert" className="mt-3 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{error}</p> : null}

      {tab === 'review' ? (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => void runReview()}
              disabled={reviewing}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-600 px-3 text-[12px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
            >
              {reviewing ? <Loader2 size={12} className="animate-spin" /> : <BarChart3 size={12} />}
              {reviewing ? '评价中…' : '评价前 3–5 章'}
            </button>
            <p className="text-[11.5px] text-ink-faint">按前 3–5 章评估题材定位、开篇吸引力、人物与商业潜力；不预测具体签约率，不替代编辑判断。</p>
          </div>

          {latest ? (
            <div className="rounded-xl border border-ink/8 bg-paper/50 p-4">
              <div className="flex flex-wrap items-baseline gap-3">
                <p className="font-serif text-[30px] leading-none text-teal-800">{Math.round(latest.score)}</p>
                <span className="text-[11.5px] text-ink-faint">/ 100 · {latest.reviewType === 'demo' ? '演示模式（仅验证流程）' : 'AI 商业评价'} · {latest.reviewScope === 'opening' ? '开篇评估' : latest.reviewScope}</span>
                <span className="ml-auto text-[11px] text-ink-faint">{new Date(latest.createdAt).toLocaleString('zh-CN')}</span>
              </div>
              {latest.summary ? <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">{latest.summary}</p> : null}
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {Object.entries(latest.scores ?? {}).filter(([key]) => key !== 'score' && key !== 'summary').map(([key, value]) => (
                  <div key={key} className="flex items-center gap-2">
                    <span className="w-20 text-[11.5px] text-ink-soft">{DIMENSION_LABEL[key] ?? key}</span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink/6">
                      <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.min(100, Number(value) || 0)}%` }} />
                    </div>
                    <span className="w-7 text-right text-[11px] tabular-nums text-ink-faint">{Math.round(Number(value) || 0)}</span>
                  </div>
                ))}
              </div>
              {latest.issues?.length ? (
                <div className="mt-3 space-y-1.5">
                  {latest.issues.slice(0, 5).map((issue, index) => (
                    <p key={index} className="rounded-lg border border-clay/20 bg-clay/[0.05] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-ink-soft">
                      <span className="font-medium text-clay">{issue.severity} · {DIMENSION_LABEL[issue.dimension ?? ''] ?? issue.dimension ?? '综合'}</span>
                      ：{issue.problem}{issue.suggestion ? `；建议：${issue.suggestion}` : ''}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-ink/12 px-3 py-5 text-center text-[12px] text-ink-faint">
              {loading ? '加载中…' : '还没有商业评价记录。生成至少一章后，点击「评价前 3–5 章」开始。'}
            </p>
          )}

          {reviews.length > 1 ? (
            <details className="text-[12px] text-ink-soft">
              <summary className="cursor-pointer text-ink-faint">历史评价（{reviews.length}）</summary>
              <ul className="mt-2 space-y-1">
                {reviews.slice(1).map((item) => (
                  <li key={item.id} className="flex items-center gap-2">
                    <span className="font-medium">{Math.round(item.score)} 分</span>
                    <span className="text-ink-faint">{new Date(item.createdAt).toLocaleString('zh-CN')}</span>
                    <span className="truncate text-ink-faint">{item.summary}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <input className="field h-8 text-[12px]" value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder="投稿平台" />
            <select className="field h-8 text-[12px]" value={reviewStatus} onChange={(e) => setReviewStatus(e.target.value)}>
              {Object.entries(SUBMISSION_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <select className="field h-8 text-[12px]" value={contractStatus} onChange={(e) => setContractStatus(e.target.value)}>
              {Object.entries(CONTRACT_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <input className="field h-8 text-[12px]" value={editorScore} onChange={(e) => setEditorScore(e.target.value)} placeholder="编辑评分 0–100" inputMode="numeric" />
            <button
              onClick={() => void addSubmission()}
              disabled={savingSubmission}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-3 text-[12px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
            >
              {savingSubmission ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
              记录投稿
            </button>
          </div>
          <input className="field h-8 w-full text-[12px]" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="拒签原因 / 编辑反馈（可选）" />

          {submissions.length ? (
            <ul className="space-y-2">
              {submissions.map((item) => (
                <li key={item.id} className="rounded-xl border border-ink/8 bg-paper/40 px-3 py-2.5 text-[12px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{item.platform || '未填写平台'}</span>
                    <span className="chip border-ink/10 bg-white text-ink-soft">{SUBMISSION_STATUS[item.reviewStatus] ?? item.reviewStatus}</span>
                    <span className="chip border-ink/10 bg-white text-ink-soft">{CONTRACT_STATUS[item.contractStatus] ?? item.contractStatus}</span>
                    {item.editorScore != null ? <span className="text-ink-faint">编辑评分 {item.editorScore}</span> : null}
                    <span className="ml-auto text-[11px] text-ink-faint">{new Date(item.createdAt).toLocaleDateString('zh-CN')}</span>
                  </div>
                  {item.rejectReason ? <p className="mt-1 text-[11.5px] text-clay">拒签/反馈：{item.rejectReason}</p> : null}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {(['pending', 'reviewing', 'rejected', 'signed'] as const).filter((value) => value !== item.reviewStatus).map((value) => (
                      <button
                        key={value}
                        onClick={() => void updateSubmission(item, { reviewStatus: value })}
                        className="rounded-md border border-ink/10 bg-white px-2 py-1 text-[11px] text-ink-soft hover:border-teal-500/40"
                      >
                        标记 {SUBMISSION_STATUS[value]}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-xl border border-dashed border-ink/12 px-3 py-5 text-center text-[12px] text-ink-faint">
              {loading ? '加载中…' : '还没有投稿记录。可记录投稿平台、编辑反馈、拒签原因与签约状态。'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
