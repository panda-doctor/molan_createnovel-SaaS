import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { cn } from '../../lib/format';

// 顺序必须与 Landing 中的区块顺序一致，否则点导航会上下反复跳
const items = [
  { href: '#features', label: '功能' },
  { href: '#integrations', label: '集成' },
  { href: '#how', label: '工作方式' },
  { href: '#quality', label: '质量门' },
  { href: '#workbench', label: '改稿台' },
  { href: '#pricing', label: '定价' },
  { href: '#faq', label: '常见问题' },
];

export function MarketingNav() {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={cn(
        'fixed inset-x-0 top-0 z-40 transition duration-300',
        scrolled ? 'border-b border-ink/8 bg-paper/85 backdrop-blur-md' : 'border-b border-transparent',
      )}
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center px-6">
        <Link to="/" className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-600 font-serif text-[15px] font-semibold text-paper">
            墨
          </span>
          <span className="text-[15px] font-semibold tracking-[0.08em]">墨阑</span>
        </Link>

        <nav className="ml-10 hidden items-center gap-5 whitespace-nowrap md:flex lg:gap-7">
          {items.map((item) => (
            <a key={item.href} href={item.href} className="text-[13.5px] text-ink-soft transition hover:text-ink">
              {item.label}
            </a>
          ))}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Link to="/login" className="rounded-lg px-3 py-2 text-[13.5px] text-ink-soft transition hover:bg-ink/5 hover:text-ink">
            登录
          </Link>
          <a
            href="#trial"
            className="group inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-[13.5px] font-medium text-white transition hover:bg-teal-500"
          >
            免费试用
            <ArrowRight size={14} className="transition group-hover:translate-x-0.5" />
          </a>
        </div>
      </div>
    </header>
  );
}
