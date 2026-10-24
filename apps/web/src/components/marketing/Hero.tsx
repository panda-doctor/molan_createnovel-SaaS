import { Link } from 'react-router-dom';
import { ArrowRight, Check, Sparkles } from 'lucide-react';

const TRUST = ['14 天免费试用', '无需信用卡', '自带 DeepSeek Key'];

/** 首屏：一句设定建书 → 设定卡锁定 → 逐章生成 → 改稿台。 */
export function Hero() {
  return (
    <section className="relative overflow-hidden px-6 pb-16 pt-28 sm:pt-32">
      <div className="pointer-events-none absolute -right-40 top-10 h-[520px] w-[520px] rounded-full bg-teal-500/8 blur-3xl" />
      <div className="pointer-events-none absolute -left-32 top-56 h-[380px] w-[380px] rounded-full bg-clay/8 blur-3xl" />

      <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1.05fr_1fr]">
        <div className="animate-fade-up">
          <div className="inline-flex items-center gap-2 rounded-full border border-teal-600/20 bg-white/60 px-3 py-1.5 text-[12px] text-teal-700">
            <Sparkles size={13} />
            面向长篇网文作者的 AI 创作工作台
          </div>

          <h1 className="mt-6 font-serif text-[34px] leading-[1.15] tracking-tight text-ink sm:text-[54px]">
            把一句设定，
            <br />
            写成
            <span className="relative mx-1 text-teal-700">
              能改、能投的初稿
              <span className="absolute inset-x-0 -bottom-1 h-[6px] rounded-full bg-teal-600/15" />
            </span>
          </h1>

          <p className="mt-6 max-w-xl text-[15.5px] leading-[1.9] text-ink-soft">
            墨阑先把世界观、人物与卷蓝图锁成设定卡，再逐章生成、逐章过质量门。
            你负责语气、节奏与最后一公里，机器负责结构、一致性与重复劳动。
          </p>

          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              to="/register"
              className="group inline-flex h-12 items-center gap-2 rounded-xl bg-teal-600 px-6 text-[15px] font-medium text-white shadow-[0_18px_36px_-18px_rgba(27,75,90,0.9)] transition hover:bg-teal-500"
            >
              免费开始写
              <ArrowRight size={16} className="transition group-hover:translate-x-0.5" />
            </Link>
            <a
              href="#how"
              className="inline-flex h-12 items-center gap-2 rounded-xl border border-ink/12 bg-white/60 px-5 text-[15px] text-ink transition hover:border-teal-500/40 hover:bg-white"
            >
              看看怎么工作
            </a>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px] text-ink-faint">
            {TRUST.map((text) => (
              <span key={text} className="inline-flex items-center gap-1.5">
                <Check size={13} className="text-moss" />
                {text}
              </span>
            ))}
          </div>
        </div>

        <div className="relative animate-fade-up [animation-delay:120ms]">
          <div className="rounded-2xl border border-ink/10 bg-white p-6 shadow-lift">
            <div className="flex items-start justify-between border-b border-ink/8 pb-4">
              <div>
                <p className="text-[11px] uppercase tracking-[0.2em] text-ink-faint">正在写</p>
                <h3 className="mt-1 font-serif text-[19px] font-semibold">《长夜灯河》</h3>
              </div>
              <span className="rounded-full border border-moss/25 bg-moss/8 px-2 py-1 text-[11px] text-moss">
                第 1 卷 · 12 / 20 章
              </span>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-3 border-b border-ink/8 pb-4">
              {[
                { label: '设定卡', value: '已锁定' },
                { label: '待复审', value: '2 章' },
                { label: '累计', value: '3.6 万字' },
              ].map((item) => (
                <div key={item.label}>
                  <p className="font-serif text-[19px] leading-none text-ink">{item.value}</p>
                  <p className="mt-1.5 text-[11.5px] text-ink-faint">{item.label}</p>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-3">
              {[
                { label: '设定卡 · 世界观与铁律', value: '已锁定 8 条', width: '100%' },
                { label: '卷蓝图 · 20 章分工', value: '已确认', width: '86%' },
                { label: '第 12 章 · 质感与人称', value: '待复审', width: '62%' },
              ].map((stage) => (
                <div key={stage.label}>
                  <div className="flex items-baseline justify-between text-[12px]">
                    <span className="text-ink-soft">{stage.label}</span>
                    <span className="text-ink">{stage.value}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-ink/6">
                    <div className="h-full rounded-full bg-teal-600/70" style={{ width: stage.width }} />
                  </div>
                </div>
              ))}
            </div>

            <p className="mt-4 text-[11px] text-ink-faint">示意图，数据为示例值</p>
          </div>
        </div>
      </div>
    </section>
  );
}
