import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bell, BookOpen, LogOut, PenLine, Settings as SettingsIcon } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { api } from '../lib/api';
import type { Notification } from '../lib/types';
import { cn, timeAgo } from '../lib/format';

const links = [
  { to: '/app', label: '书架', icon: BookOpen, end: true },
  { to: '/app/books/new', label: '开新书', icon: PenLine, end: false },
  { to: '/app/settings', label: '设置', icon: SettingsIcon, end: false },
];

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    api.notifications().then(setNotifications).catch(() => setNotifications([]));
  }, []);

  const unread = notifications.filter((item) => !item.read).length;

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
            <div className="relative">
              <button
                className="relative rounded-lg p-2 text-ink-soft transition hover:bg-ink/5 hover:text-ink"
                onClick={() => setOpen((value) => !value)}
              >
                <Bell size={17} />
                {unread > 0 ? <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-clay" /> : null}
              </button>
              {open ? (
                <div className="absolute right-0 top-11 w-80 animate-fade-up overflow-hidden rounded-xl border border-ink/10 bg-white shadow-lift">
                  <div className="flex items-center justify-between border-b border-ink/8 px-4 py-3">
                    <span className="text-[13px] font-medium">通知</span>
                    <button
                      className="text-[12px] text-teal-600 hover:underline"
                      onClick={() => {
                        void api.readNotifications();
                        setNotifications((items) => items.map((item) => ({ ...item, read: 1 })));
                      }}
                    >
                      全部已读
                    </button>
                  </div>
                  <div className="max-h-80 overflow-auto">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-8 text-center text-[13px] text-ink-faint">暂无通知</p>
                    ) : notifications.map((item) => (
                      <div key={item.id} className="border-b border-ink/5 px-4 py-3 last:border-0">
                        <p className="text-[13px] font-medium">{item.title}</p>
                        <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">{item.body}</p>
                        <p className="mt-1 text-[11px] text-ink-faint">{timeAgo(item.created_at)}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>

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
        <Outlet />
      </main>
    </div>
  );
}
