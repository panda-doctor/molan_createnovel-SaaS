import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { BookOpen, LogOut, Menu, PenLine, Settings as SettingsIcon, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { cn } from '../lib/format';
import { EmailVerificationBanner } from './EmailVerificationBanner';
import { NotificationMenu } from './notifications/NotificationMenu';

const links = [
  { to: '/app', label: '书架', icon: BookOpen, end: true },
  { to: '/app/books/new', label: '开新书', icon: PenLine, end: false },
  { to: '/app/settings', label: '设置', icon: SettingsIcon, end: false },
  { to: '/app/compliance', label: '合规', icon: ShieldCheck, end: false },
];

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  return (
    <div className="min-h-screen">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-teal-600 focus:px-3 focus:py-2 focus:text-[13px] focus:font-medium focus:text-white"
      >
        跳到主要内容
      </a>
      <header className="fixed inset-x-0 top-0 z-40 border-b border-ink/8 bg-paper/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1480px] items-center gap-6 px-6">
          <Link to="/app" className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-600 font-serif text-[15px] font-semibold text-paper">
              墨
            </span>
            <span className="text-[15px] font-semibold tracking-[0.08em]">墨阑</span>
          </Link>

          <button
            onClick={() => setMenuOpen((value) => !value)}
            aria-label={menuOpen ? '关闭菜单' : '打开菜单'}
            aria-expanded={menuOpen}
            className="rounded-lg p-2 text-ink-soft transition hover:bg-ink/5 hover:text-ink md:hidden"
          >
            {menuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>

          <nav className="hidden items-center gap-1 md:flex">
            {links.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) => cn(
                  'flex items-center gap-2 rounded-lg px-3 py-2 text-[13.5px] transition',
                  isActive ? 'bg-teal-600/8 text-teal-700' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
                )}
              >
                <Icon size={15} />
                {label}
              </NavLink>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <NotificationMenu />

            <div className="mx-1 h-6 w-px bg-ink/10" />

            <div className="flex items-center gap-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-full bg-teal-600/10 text-[13px] font-semibold text-teal-700">
                {user?.name?.slice(0, 1) ?? '作'}
              </span>
              <span className="hidden text-[13px] text-ink-soft sm:block">{user?.name}</span>
              <button
                className="rounded-lg p-2 text-ink-faint transition hover:bg-ink/5 hover:text-ink"
                title="退出登录"
                aria-label="退出登录"
                onClick={async () => {
                  await logout();
                  navigate('/login');
                }}
              >
                <LogOut size={15} />
              </button>
            </div>
          </div>
        </div>

        {menuOpen ? (
          <div className="absolute inset-x-0 top-16 border-b border-ink/8 bg-paper/95 px-4 py-3 shadow-lift backdrop-blur-md md:hidden">
            <nav className="flex flex-col gap-1">
              {links.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={() => setMenuOpen(false)}
                  className={({ isActive }) => cn(
                    'flex items-center gap-2 rounded-lg px-3 py-2.5 text-[13.5px] transition',
                    isActive ? 'bg-teal-600/8 text-teal-700' : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
                  )}
                >
                  <Icon size={15} />
                  {label}
                </NavLink>
              ))}
              <button
                onClick={async () => {
                  setMenuOpen(false);
                  await logout();
                  navigate('/login');
                }}
                className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[13.5px] text-ink-soft transition hover:bg-ink/5 hover:text-ink"
              >
                <LogOut size={15} /> 退出登录
              </button>
            </nav>
          </div>
        ) : null}
      </header>

      <main id="main-content" tabIndex={-1} className="pt-16">
        <EmailVerificationBanner />
        <Outlet />
      </main>
    </div>
  );
}
