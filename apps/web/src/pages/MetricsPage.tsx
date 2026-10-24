import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { ArrowLeft } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import type { MetricsResponse } from '../lib/types';
import { formatNumber } from '../lib/format';
import { PageEmpty, PageError, PageLoading } from '../components/ui/PageState';

const CARD_STYLE = 'rounded-2xl border border-ink/8 bg-white/70 px-5 py-4';

export default function MetricsPage() {
  const { id = '' } = useParams();
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const metrics = await api.metrics(id);
      setData(metrics);
      // 标题失败不影响指标展示
      api.book(id).then((book) => setTitle(book.title)).catch(() => setTitle(''));
    } catch (caught) {
      setData(null);
      setError(caught instanceof ApiError ? caught.message : '统计失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <PageLoading label="正在统计" />;

  if (error || !data) {
    return (
      <PageError
        title="统计加载失败"
        message={error || '统计失败，请稍后重试'}
        onRetry={() => void load()}
        backTo={`/app/books/${id}`}
        backLabel="返回书籍"
      />
    );
  }

  const { summary, chapters } = data;

  if (chapters.length === 0) {
    return (
      <PageEmpty
        title="还没有可统计的章节"
        description="先生成章节，质量看板会自动汇总字数、句长、对话占比与 AI 套话。"
        backTo={`/app/books/${id}`}
        backLabel="返回书籍"
      />
    );
  }
  const cards = [
    { label: '平均字数', value: formatNumber(summary.avgWordCount), unit: '字 / 章' },
    { label: '平均段长', value: String(summary.avgParagraphLength), unit: '字' },
    { label: '平均句长', value: String(summary.avgSentenceLength), unit: '字' },
    { label: '对话占比', value: `${summary.avgDialogueRatio}%`, unit: '按行计' },
    { label: 'AI 词', value: String(summary.aiHitsPerChapter), unit: '次 / 章' },
    { label: '开篇钩子', value: `${summary.openingHookRate}%`, unit: `${summary.chapters} 章样本` },
  ];

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <Link to={`/app/books/${id}`} className="inline-flex items-center gap-1.5 text-[13px] text-ink-soft transition hover:text-ink">
        <ArrowLeft size={14} /> 返回书籍
      </Link>

      <header className="mt-5">
        <p className="label">质量看板</p>
        <h1 className="mt-2 font-serif text-[28px] leading-tight tracking-tight">{title}</h1>
        <p className="mt-2 text-[13px] text-ink-soft">
          指标口径与生成侧一致：句长按 。！？… 切分，段长按空行切分，对话占比按含引号的行统计。
        </p>
      </header>

      <div className="mt-7 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {cards.map((card) => (
          <div key={card.label} className={CARD_STYLE}>
            <p className="text-[11px] text-ink-faint">{card.label}</p>
            <p className="mt-1.5 font-serif text-[24px] leading-none">{card.value}</p>
            <p className="mt-1 text-[10.5px] text-ink-faint">{card.unit}</p>
          </div>
        ))}
      </div>

      <div className="mt-6 grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[13.5px] font-medium">AI 套话趋势</h2>
            <span className="text-[11px] text-ink-faint">目标：每章 ≤ 3</span>
          </div>
          <div className="mt-4 h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chapters} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid stroke="rgba(26,26,26,0.06)" vertical={false} />
                <XAxis dataKey="chapterIndex" tick={{ fontSize: 11, fill: '#8C8880' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#8C8880' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{ borderRadius: 12, border: '1px solid rgba(26,26,26,0.1)', fontSize: 12 }}
                  labelFormatter={(value) => `第 ${value} 章`}
                />
                <Line type="monotone" dataKey="aiHits" name="AI 词" stroke="#B7791F" strokeWidth={2} dot={{ r: 2.5 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[13.5px] font-medium">字数分布</h2>
            <span className="text-[11px] text-ink-faint">硬门：1800 – 2800</span>
          </div>
          <div className="mt-4 h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chapters} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid stroke="rgba(26,26,26,0.06)" vertical={false} />
                <XAxis dataKey="chapterIndex" tick={{ fontSize: 11, fill: '#8C8880' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#8C8880' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{ borderRadius: 12, border: '1px solid rgba(26,26,26,0.1)', fontSize: 12 }}
                  labelFormatter={(value) => `第 ${value} 章`}
                />
                <Bar dataKey="wordCount" name="字数" radius={[4, 4, 0, 0]}>
                  {chapters.map((chapter) => (
                    <Cell key={chapter.chapterIndex} fill={chapter.wordCount >= 1800 && chapter.wordCount <= 2800 ? '#2A6B7C' : '#B4372F'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      <section className="mt-6 overflow-hidden rounded-2xl border border-ink/8 bg-white/70">
        <div className="border-b border-ink/8 px-5 py-3">
          <h2 className="text-[13.5px] font-medium">逐章明细</h2>
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-[720px] text-left text-[12.5px]">
            <thead className="bg-paper-warm/50 text-[11px] uppercase tracking-wider text-ink-faint">
              <tr>
                <th className="px-5 py-2.5 font-normal">章</th>
                <th className="px-3 py-2.5 font-normal">标题</th>
                <th className="px-3 py-2.5 text-right font-normal">字数</th>
                <th className="px-3 py-2.5 text-right font-normal">段长</th>
                <th className="px-3 py-2.5 text-right font-normal">句长</th>
                <th className="px-3 py-2.5 text-right font-normal">对话</th>
                <th className="px-3 py-2.5 text-right font-normal">AI 词</th>
                <th className="px-5 py-2.5 text-right font-normal">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/6">
              {chapters.map((chapter) => (
                <tr key={chapter.chapterIndex} className="transition hover:bg-paper-warm/40">
                  <td className="px-5 py-2.5 tabular-nums text-ink-faint">{chapter.chapterIndex}</td>
                  <td className="max-w-[240px] truncate px-3 py-2.5">{chapter.title}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatNumber(chapter.wordCount)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{chapter.avgParagraphLength}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{chapter.avgSentenceLength}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{chapter.dialogueRatio}%</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{chapter.aiHits}</td>
                  <td className="px-5 py-2.5 text-right">
                    <span className={chapter.status === 'needs_review' ? 'text-clay' : 'text-moss'}>
                      {chapter.status === 'needs_review' ? '待复审' : chapter.status === 'approved' ? '已通过' : '已生成'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
