import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';

/**
 * 落地页定价卡。数字必须与 apps/api/src/plans.ts 的 PLAN_LIMITS 一致
 * （应用内购买弹窗的文案由 apps/api/src/billing/plans.ts 从同一份限额派生）。
 * 改档位时：plans.ts → billing/plans.ts（自动跟随）→ 本文件。
 */
const plans = [
  {
    name: '试用',
    price: '0',
    unit: '14 天',
    desc: '先确认产出是不是你要的东西',
    features: [
      '1 本在写作品',
      '每天生成 1 章',
      '每卷最多 3 章',
      '未导出前每章可重生成 1 次',
      '完整审稿报告与质量看板',
      'TXT / DOCX 导出',
    ],
    cta: '免费开始',
    highlight: false,
  },
  {
    name: '创作者',
    price: '39',
    unit: '每月',
    desc: '一个作者，同时维护 1–3 本书',
    features: [
      '3 本在写作品',
      '每本每天 4 章',
      '每卷最多 18 章',
      '不限次修改与重生成',
      '版本历史与选区重写',
      'TXT / DOCX 导出',
    ],
    cta: '选择创作者',
    highlight: true,
  },
  {
    name: '工作室',
    price: '199',
    unit: '每月',
    desc: '多书并行，额度更高',
    features: [
      '6 本在写作品',
      '每本每天 6 章',
      '每卷最多 30 章',
      '优先队列与批量导出（排期中）',
      '不限次修改与重生成',
      'TXT / DOCX 导出',
    ],
    cta: '选择工作室',
    highlight: false,
  },
];

export function Pricing() {
  return (
    <section id="pricing" className="scroll-mt-20 border-t border-ink/8 bg-paper-warm/40 px-6 py-20">
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto max-w-2xl text-center">
          <p className="label">定价</p>
          <h2 className="mt-3 font-serif text-[34px] leading-tight tracking-tight">为工具付费，不为 token 付费</h2>
          <p className="mt-4 text-[15px] leading-[1.9] text-ink-soft">
            模型调用走你自己的 DeepSeek Key，费用直接结算给模型厂商。我们不抽成、不做额度加价。
          </p>
        </div>

        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {plans.map((plan) => (
            <div
              key={plan.name}
              className={`relative flex flex-col rounded-2xl border p-6 transition duration-300 hover:-translate-y-1 ${
                plan.highlight
                  ? 'border-teal-600/30 bg-white shadow-lift'
                  : 'border-ink/10 bg-white/60 hover:border-ink/20'
              }`}
            >
              {plan.highlight ? (
                <span className="absolute -top-3 left-6 rounded-full bg-teal-600 px-2.5 py-1 text-[11px] font-medium text-white">
                  最受欢迎
                </span>
              ) : null}
              <h3 className="text-[15px] font-semibold">{plan.name}</h3>
              <p className="mt-1 text-[12.5px] text-ink-faint">{plan.desc}</p>
              <div className="mt-5 flex items-baseline gap-1.5">
                <span className="font-serif text-[38px] leading-none">{`¥${plan.price}`}</span>
                <span className="text-[12.5px] text-ink-faint">{plan.unit}</span>
              </div>
              <ul className="mt-6 flex-1 space-y-2.5 border-t border-ink/8 pt-5">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex items-start gap-2 text-[13px] text-ink-soft">
                    <Check size={14} className="mt-0.5 shrink-0 text-moss" />
                    {feature}
                  </li>
                ))}
              </ul>
              <Link
                to="/register"
                className={`mt-6 inline-flex h-10 items-center justify-center rounded-xl text-[13.5px] font-medium transition ${
                  plan.highlight
                    ? 'bg-teal-600 text-white hover:bg-teal-500'
                    : 'border border-ink/12 bg-white text-ink hover:border-teal-500/40'
                }`}
              >
                {plan.cta}
              </Link>
            </div>
          ))}
        </div>

        <p className="mt-8 text-center text-[12px] text-ink-faint">
          免费版含 14 天试用期，到期后仍可阅读、改稿、查看审稿报告与导出 TXT / DOCX。价格为人民币含税参考价。
        </p>
      </div>
    </section>
  );
}
