import { Link } from 'react-router-dom';
import { MarketingNav } from '../components/marketing/MarketingNav';
import { Hero } from '../components/marketing/Hero';
import { HowItWorks } from '../components/marketing/HowItWorks';
import { QualitySection } from '../components/marketing/QualitySection';
import { WorkbenchPreview } from '../components/marketing/WorkbenchPreview';
import { Pricing } from '../components/marketing/Pricing';

const STATS = [
  { value: '2,200', unit: '字 / 章', label: '目标区间，机器与人工同一口径' },
  { value: '12', unit: '项', label: '硬指标在落库前拦截' },
  { value: '5', unit: '章 / 卷', label: '断点续跑，重复触发不重复写' },
  { value: '0', unit: '抽成', label: '模型费用由你的 Key 直付' },
];

const FAQ = [
  {
    q: '我的 API Key 安全吗？',
    a: 'Key 使用 AES-256-GCM 信封加密后存储，只在生成任务的进程内解密，接口只回显后四位，日志与错误上报均做脱敏。你可以随时撤销并重新绑定。',
  },
  {
    q: '生成的内容归谁？',
    a: '归你。平台不参与署名、不用于训练、不做二次分发。导出为标准 TXT，可自行排版后投稿。',
  },
  {
    q: '能直接投稿吗？',
    a: '不建议。墨阑的定位是「可投稿的初稿 + 可控的改稿台」：机器负责结构与一致性，人负责语气、节奏与最后一公里。',
  },
];

export default function Landing() {
  return (
    <div className="min-h-screen">
      <MarketingNav />
      <Hero />

      <section className="border-y border-ink/8 bg-white/45 px-6 py-10">
        <div className="mx-auto grid max-w-6xl grid-cols-2 gap-8 md:grid-cols-4">
          {STATS.map((stat) => (
            <div key={stat.unit + stat.value}>
              <p className="font-serif text-[30px] leading-none tracking-tight text-ink">
                {stat.value}
                <span className="ml-1 text-[13px] font-sans font-normal text-ink-faint">{stat.unit}</span>
              </p>
              <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">{stat.label}</p>
            </div>
          ))}
        </div>
      </section>

      <HowItWorks />
      <QualitySection />
      <WorkbenchPreview />
      <Pricing />

      <section className="border-t border-ink/8 px-6 py-20">
        <div className="mx-auto max-w-3xl">
          <p className="label">常见问题</p>
          <h2 className="mt-3 font-serif text-[30px] leading-tight tracking-tight">在开始之前，你可能想知道</h2>
          <div className="mt-8 divide-y divide-ink/8 border-y border-ink/8">
            {FAQ.map((item) => (
              <details key={item.q} className="group py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between text-[15px] font-medium">
                  {item.q}
                  <span className="text-ink-faint transition group-open:rotate-45">+</span>
                </summary>
                <p className="mt-3 text-[14px] leading-[1.9] text-ink-soft">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-ink/8 bg-teal-700 px-6 py-16 text-paper">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-6">
          <div>
            <h2 className="font-serif text-[30px] leading-tight">今晚就把第一卷跑出来</h2>
            <p className="mt-2 text-[14px] text-paper/70">绑定你的 DeepSeek Key，第一本书免费。</p>
          </div>
          <Link
            to="/register"
            className="inline-flex h-12 items-center rounded-xl bg-paper px-6 text-[15px] font-medium text-teal-800 transition hover:bg-white"
          >
            创建账号
          </Link>
        </div>
      </section>

      <footer className="border-t border-ink/8 px-6 py-10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 text-[12.5px] text-ink-faint">
          <div className="flex items-center gap-2.5">
            <span className="grid h-7 w-7 place-items-center rounded-md bg-teal-600 font-serif text-[13px] text-paper">墨</span>
            <span>墨阑 · 长篇创作工作台</span>
          </div>
          <div className="flex items-center gap-5">
            <span>用户协议</span>
            <span>隐私政策</span>
            <span>内容规范</span>
            <span>© 2026 Molan Studio</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
