import { Link } from 'react-router-dom';
import { MarketingNav } from '../components/marketing/MarketingNav';
import { Hero } from '../components/marketing/Hero';
import { FeatureGrid } from '../components/marketing/FeatureGrid';
import { HowItWorks } from '../components/marketing/HowItWorks';
import { QualitySection } from '../components/marketing/QualitySection';
import { WorkbenchPreview } from '../components/marketing/WorkbenchPreview';
import { Pricing } from '../components/marketing/Pricing';
import { CtaSection } from '../components/marketing/CtaSection';

interface FooterItem {
  label: string;
  href?: string;
}

const FAQ = [
  {
    q: '我的 API Key 安全吗？',
    a: 'Key 使用 AES-256-GCM 信封加密后存储，只在生成任务的进程内解密，接口只回显后四位，日志与错误上报均做脱敏。你可以随时撤销并重新绑定。',
  },
  {
    q: '生成的内容归谁？',
    a: '归你。平台不参与署名、不用于训练、不做二次分发。导出为 TXT 或 DOCX，可自行排版后投稿。',
  },
  {
    q: '能直接投稿吗？',
    a: '不建议。墨阑的定位是「可投稿的初稿 + 可控的改稿台」：机器负责结构与一致性，人负责语气、节奏与最后一公里。',
  },
];

const FOOTER_LINKS: { title: string; items: FooterItem[] }[] = [
  {
    title: '产品',
    items: [
      { label: '功能亮点', href: '#features' },
      { label: '工作方式', href: '#how' },
      { label: '质量门', href: '#quality' },
      { label: '改稿台', href: '#workbench' },
      { label: '定价', href: '#pricing' },
    ],
  },
  {
    title: '资源',
    items: [
      { label: '常见问题', href: '#faq' },
      { label: '开始写作', href: '#start' },
    ],
  },
  {
    title: '账号',
    items: [
      { label: '登录', href: '/login' },
      { label: '注册', href: '/register' },
    ],
  },
  {
    title: '公司法务',
    items: [
      { label: '用户协议', href: '/terms' },
      { label: '隐私政策', href: '/privacy' },
      { label: '内容规范', href: '/content-policy' },
    ],
  },
];

export default function Landing() {
  return (
    <div className="min-h-screen">
      <MarketingNav />

      <main>
        <Hero />
        <FeatureGrid />
        <HowItWorks />
        <QualitySection />
        <WorkbenchPreview />
        <Pricing />

        <section id="faq" className="scroll-mt-20 border-t border-ink/8 px-6 py-20">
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

        <CtaSection />
      </main>

      <footer className="border-t border-ink/8 px-6 py-12">
        <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-[1.4fr_repeat(4,1fr)]">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="grid h-7 w-7 place-items-center rounded-md bg-teal-600 font-serif text-[13px] text-paper">墨</span>
              <span className="text-[13.5px] font-medium">墨阑</span>
            </div>
            <p className="mt-3 max-w-[240px] text-[12px] leading-relaxed text-ink-faint">
              给长篇网文作者的 AI 创作工作台：设定卡锁世界观，卷蓝图拆章节，质量门与版本链兜底。
            </p>
          </div>

          {FOOTER_LINKS.map((group) => (
            <div key={group.title}>
              <p className="text-[12px] font-medium text-ink">{group.title}</p>
              <ul className="mt-3 space-y-2">
                {group.items.map((item) => (
                  <li key={item.label}>
                    {item.href ? (
                      item.href.startsWith('#') ? (
                        <a href={item.href} className="text-[12px] text-ink-faint transition hover:text-ink">
                          {item.label}
                        </a>
                      ) : (
                        <Link to={item.href} className="text-[12px] text-ink-faint transition hover:text-ink">
                          {item.label}
                        </Link>
                      )
                    ) : (
                      <span className="text-[12px] text-ink-faint">{item.label}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mx-auto mt-10 flex max-w-6xl flex-wrap items-center justify-between gap-3 border-t border-ink/8 pt-5 text-[11.5px] text-ink-faint">
          <span>© 2026 墨阑 · Molan Studio</span>
          <span>AI 辅助生成，作者对最终内容负责</span>
        </div>
      </footer>
    </div>
  );
}
