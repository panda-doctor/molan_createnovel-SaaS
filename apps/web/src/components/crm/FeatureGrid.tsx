import { BellRing, BarChart3, GitBranch, Inbox, ShieldCheck, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface Feature {
  icon: LucideIcon;
  title: string;
  desc: string;
}

const FEATURES: Feature[] = [
  {
    icon: Inbox,
    title: '线索统一收口',
    desc: '官网表单、企业微信、邮件与导出表格汇入同一处，重复线索按邮箱与手机号自动合并。',
  },
  {
    icon: GitBranch,
    title: '管道阶段自定义',
    desc: '阶段顺序、进入条件与必填字段按你的销售流程配置，不合适的阶段可以直接关掉。',
  },
  {
    icon: BellRing,
    title: '跟进不会漏',
    desc: '超过约定周期未联系的商机自动进入待办，交接时新负责人能看到完整沟通记录。',
  },
  {
    icon: Users,
    title: '团队协同',
    desc: '同一客户可多人跟进，支持 @同事、共享视图与线索分配，避免撞单与信息孤岛。',
  },
  {
    icon: BarChart3,
    title: '真实转化报表',
    desc: '按阶段、负责人、来源拆解转化率与成交周期，口径与管道一致，不用再对表。',
  },
  {
    icon: ShieldCheck,
    title: '权限与留痕',
    desc: '字段级权限控制敏感金额与联系方式，关键操作留痕，可追溯到人与时间。',
  },
];

export function FeatureGrid() {
  return (
    <section id="features" className="scroll-mt-20 border-y border-ink/8 bg-white/45 px-6 py-16 sm:py-20">
      <div className="mx-auto max-w-6xl">
        <div className="max-w-2xl">
          <p className="label">功能亮点</p>
          <h2 className="mt-3 font-serif text-[28px] leading-tight tracking-tight sm:text-[32px]">
            销售团队每天要用的六件事，都在一条管道里
          </h2>
          <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">
            不做大而全的 CRM，只把「线索进来、推进、成交、复盘」这条主线做扎实。
          </p>
        </div>

        <div className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <article
                key={feature.title}
                className="group rounded-2xl border border-ink/8 bg-paper/70 p-5 transition duration-300 hover:-translate-y-0.5 hover:border-teal-600/25 hover:bg-white hover:shadow-paper"
              >
                <span className="grid h-9 w-9 place-items-center rounded-lg border border-teal-600/15 bg-teal-600/8 text-teal-700">
                  <Icon size={17} />
                </span>
                <h3 className="mt-4 text-[15px] font-medium text-ink">{feature.title}</h3>
                <p className="mt-2 text-[13px] leading-[1.75] text-ink-soft">{feature.desc}</p>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
