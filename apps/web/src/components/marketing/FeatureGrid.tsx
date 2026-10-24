import { BadgeCheck, FileDown, GitBranch, Layers, Map, ShieldCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface Feature {
  icon: LucideIcon;
  title: string;
  desc: string;
}

const FEATURES: Feature[] = [
  {
    icon: Layers,
    title: '设定卡锁住世界观',
    desc: '世界观、力量体系、主角团与铁律一次生成，后续章节按同一套硬约束写作，减少前后矛盾。',
  },
  {
    icon: Map,
    title: '卷蓝图拆到每一章',
    desc: '先定卷主题与卷末钩子，再把 20–25 章的任务写清楚；生成前就能改，不用写完再返工。',
  },
  {
    icon: ShieldCheck,
    title: '逐章质量门',
    desc: '字数、AI 套话、禁意象、引号外人称逐项判定，不合格自动重写，仍不过就转人工复审。',
  },
  {
    icon: GitBranch,
    title: '版本链与回滚',
    desc: '每次保存、重生成、回滚都留版本，可 diff、可回退；正文永远能找回上一版。',
  },
  {
    icon: BadgeCheck,
    title: 'AI 标识与留痕',
    desc: '导出自动带显式声明与机器可读标识，章节级记录模型与标识版本，投稿与合规都有据。',
  },
  {
    icon: FileDown,
    title: 'TXT / DOCX 导出',
    desc: 'TXT 保持纯文本，DOCX 带封面、目录、页脚与 AI 标识；百万字也能按章节组织。',
  },
];

export function FeatureGrid() {
  return (
    <section id="features" className="scroll-mt-20 border-y border-ink/8 bg-white/45 px-6 py-16 sm:py-20">
      <div className="mx-auto max-w-6xl">
        <div className="max-w-2xl">
          <p className="label">功能亮点</p>
          <h2 className="mt-3 font-serif text-[28px] leading-tight tracking-tight sm:text-[32px]">
            写长篇真正费力的六件事，交给工作台
          </h2>
          <p className="mt-3 text-[14px] leading-relaxed text-ink-soft">
            不做一键成书，只把「设定不崩、蓝图可改、质量可判、版本可回」做扎实。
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
