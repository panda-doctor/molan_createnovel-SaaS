import { Check, Minus } from 'lucide-react';

const CHECKS = [
  { label: '字数（去空白）', value: '2,246', rule: '2,200 – 2,450', pass: true },
  { label: 'AI 套话合计', value: '1', rule: '≤ 3', pass: true },
  { label: '禁意象', value: '0', rule: '= 0', pass: true },
  { label: '引号外第一人称', value: '0', rule: '= 0', pass: true },
  { label: '叙事类 P0', value: '0', rule: '= 0', pass: true },
  { label: '对话占比', value: '24%', rule: '≥ 20%', pass: true },
];

const DIMENSIONS = [
  { name: '文笔', score: 8 },
  { name: '代入感', score: 7 },
  { name: '开篇', score: 9 },
  { name: '节奏', score: 8 },
  { name: '连贯性', score: 8 },
  { name: 'AI 痕迹', score: 9 },
];

export function QualitySection() {
  return (
    <section id="quality" className="scroll-mt-20 border-t border-ink/8 bg-paper-warm/40 px-6 py-20">
      <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-2">
        <div>
          <p className="label">质量门</p>
          <h2 className="mt-3 font-serif text-[34px] leading-tight tracking-tight">
            机器先拦一遍，
            <br />
            人只看值得看的部分
          </h2>
          <p className="mt-5 text-[15px] leading-[1.9] text-ink-soft">
            用词红线交给精确扫描，叙事判断交给审稿模型，两者分开。
            只有"设定矛盾、逻辑硬伤、重演前章、没完成任务"才阻断；文风问题只记录，不逼模型反复自我否决。
          </p>
          <p className="mt-4 text-[15px] leading-[1.9] text-ink-soft">
            每个不通过的章节都会带着问题清单落库，标为待复审——不会静默消失，也不会拖住整卷。
          </p>

          <div className="mt-8 grid max-w-md grid-cols-3 gap-4">
            {[
              { value: '12', label: '硬指标' },
              { value: '7', label: '审稿维度' },
              { value: '2', label: '轮重写上限' },
            ].map((item) => (
              <div key={item.label}>
                <p className="font-serif text-[28px] leading-none text-teal-700">{item.value}</p>
                <p className="mt-1.5 text-[12px] text-ink-faint">{item.label}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="relative">
          <div className="rounded-2xl border border-ink/10 bg-white p-6 shadow-lift">
            <div className="flex items-center justify-between border-b border-ink/8 pb-3">
              <p className="text-[13px] font-medium">第 12 章 · 质量门</p>
              <span className="chip border-moss/25 bg-moss/10 text-moss">
                <Check size={12} /> 通过
              </span>
            </div>

            <ul className="mt-4 divide-y divide-ink/6">
              {CHECKS.map((check) => (
                <li key={check.label} className="flex items-center gap-3 py-2.5">
                  <span
                    className={
                      check.pass
                        ? 'grid h-5 w-5 place-items-center rounded-full bg-moss/12 text-moss'
                        : 'grid h-5 w-5 place-items-center rounded-full bg-clay/12 text-clay'
                    }
                  >
                    {check.pass ? <Check size={12} /> : <Minus size={12} />}
                  </span>
                  <span className="text-[13px] text-ink">{check.label}</span>
                  <span className="ml-auto text-[13px] font-medium tabular-nums">{check.value}</span>
                  <span className="w-20 text-right text-[11.5px] text-ink-faint">{check.rule}</span>
                </li>
              ))}
            </ul>

            <div className="mt-5 border-t border-ink/8 pt-4">
              <p className="text-[11px] uppercase tracking-[0.18em] text-ink-faint">审稿维度</p>
              <div className="mt-3 space-y-2.5">
                {DIMENSIONS.map((dim) => (
                  <div key={dim.name} className="flex items-center gap-3">
                    <span className="w-14 text-[12.5px] text-ink-soft">{dim.name}</span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink/6">
                      <div
                        className="h-full rounded-full bg-teal-500 transition-all duration-700"
                        style={{ width: `${dim.score * 10}%` }}
                      />
                    </div>
                    <span className="w-5 text-right text-[12px] tabular-nums text-ink-faint">{dim.score}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="absolute -right-3 -top-3 rounded-lg border border-clay/25 bg-clay/10 px-2.5 py-1.5 text-[11px] text-clay shadow-xs">
            P1 不阻断
          </div>
        </div>
      </div>
    </section>
  );
}
