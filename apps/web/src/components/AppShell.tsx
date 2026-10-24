import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { BookOpen, LogOut, PenLine, Settings as SettingsIcon } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { cn } from '../lib/format';
import { EmailVerificationBanner } from './EmailVerificationBanner';
import { NotificationMenu } from './notifications/NotificationMenu';

const links = [
  { to: '/app', label: '书架', icon: BookOpen, end: true },
  { to: '/app/books/new', label: '开新书', icon: PenLine, end: false },
  { to: '/app/settings', label: '设置', icon: SettingsIcon, end: false },
];

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="min-h-screen">
      <header className="fixed inset-x-0 top-0 z-40 border-b border-ink/8 bg-paper/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1480px] items-center gap-6 px-6">
          <Link to="/app" className="flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-teal-600 font-serif text-[15px] font-semibold text-paper">
              墨
            </span>
            <span className="text-[15px] font-semibold tracking-[0.08em]">墨阑</span>
          </Link>

          <nav className="flex items-center gap-1">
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
      </header>

      <main className="pt-16">
        <EmailVerificationBanner />
        <Outlet />
      </main>
    </div>
  );
}
