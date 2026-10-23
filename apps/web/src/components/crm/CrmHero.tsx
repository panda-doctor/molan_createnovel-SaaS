import { ArrowRight, Check, Sparkles, TrendingUp } from 'lucide-react';

const TRUST_POINTS = ['14 天免费试用', '无需信用卡', '5 分钟导入现有线索'];

const STAGES = [
  { label: '新建线索', count: 12, amount: '¥86 万', width: '84%' },
  { label: '需求确认', count: 8, amount: '¥64 万', width: '62%' },
  { label: '方案报价', count: 6, amount: '¥52 万', width: '48%' },
  { label: '商务谈判', count: 4, amount: '¥38 万', width: '34%' },
  { label: '已成交', count: 3, amount: '¥26 万', width: '22%' },
];

export function CrmHero() {
  return (
    <section className="relative overflow-hidden px-6 pb-16 pt-28 sm:pt-32">
      <div className="pointer-events-none absolute -right-40 top-10 h-[520px] w-[520px] rounded-full bg-teal-500/8 blur-3xl" />
      <div className="pointer-events-none absolute -left-32 top-56 h-[380px] w-[380px] rounded-full bg-clay/8 blur-3xl" />

      <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1.05fr_1fr]">
        <div className="animate-fade-up">
          <div className="inline-flex items-center gap-2 rounded-full border border-teal-600/20 bg-white/60 px-3 py-1.5 text-[12px] text-teal-700">
            <Sparkles size={13} />
            面向 B2B 销售团队的客户管道系统
          </div>

          <h1 className="mt-6 font-serif text-[34px] leading-[1.15] tracking-tight text-ink sm:text-[54px]">
            把每一条线索，
            <br />
            推进成
            <span className="relative mx-1 text-teal-700">
              可预测的收入
              <span className="absolute inset-x-0 -bottom-1 h-[6px] rounded-full bg-teal-600/15" />
            </span>
          </h1>

          <p className="mt-6 max-w-xl text-[15.5px] leading-[1.9] text-ink-soft">
            墨阑把线索归集、阶段推进、跟进记录与成交预测放进同一条销售管道。
            销售在推进商机，管理者在同一个视图里看到真实进度，而不是周末手工汇总的表格。
          </p>

          <div className="mt-9 flex flex-wrap items-center gap-3">
            <a
              href="#trial"
              className="group inline-flex h-12 items-center gap-2 rounded-xl bg-teal-600 px-6 text-[15px] font-medium text-white shadow-[0_18px_36px_-18px_rgba(27,75,90,0.9)] transition hover:bg-teal-500"
            >
              免费试用 14 天
              <ArrowRight size={16} className="transition group-hover:translate-x-0.5" />
            </a>
            <a
              href="#pipeline"
              className="inline-flex h-12 items-center gap-2 rounded-xl border border-ink/12 bg-white/60 px-5 text-[15px] text-ink transition hover:border-teal-500/40 hover:bg-white"
            >
              <TrendingUp size={16} />
              查看管道示例
            </a>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px] text-ink-faint">
            {TRUST_POINTS.map((text) => (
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
                <p className="text-[11px] uppercase tracking-[0.2em] text-ink-faint">本月管道</p>
                <h3 className="mt-1 font-serif text-[19px] font-semibold">华东区 · 直销团队</h3>
              </div>
              <span className="rounded-full border border-moss/25 bg-moss/8 px-2 py-1 text-[11px] text-moss">
                预测达成 92%
              </span>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-3 border-b border-ink/8 pb-4">
              {[
                { label: '在跟商机', value: '33' },
                { label: '预计成交', value: '¥180 万' },
                { label: '平均周期', value: '21 天' },
              ].map((item) => (
                <div key={item.label}>
                  <p className="font-serif text-[19px] leading-none text-ink">{item.value}</p>
                  <p className="mt-1.5 text-[11.5px] text-ink-faint">{item.label}</p>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-3">
              {STAGES.map((stage) => (
                <div key={stage.label}>
                  <div className="flex items-baseline justify-between text-[12px]">
                    <span className="text-ink-soft">
                      {stage.label}
                      <span className="ml-1.5 text-ink-faint">{stage.count}</span>
                    </span>
                    <span className="tabular-nums text-ink">{stage.amount}</span>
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
