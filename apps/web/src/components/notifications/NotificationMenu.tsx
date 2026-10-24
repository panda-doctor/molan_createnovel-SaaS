import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bell, Loader2, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import type { Notification } from '../../lib/types';
import { cn, timeAgo } from '../../lib/format';

/** 顶栏通知：刷新、单条已读、站内跳转、点击外部关闭。 */
export function NotificationMenu() {
  const [items, setItems] = useState<Notification[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setItems(await api.notifications());
    } catch {
      setItems([]);
      setError('通知加载失败，请重试');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const unread = (items ?? []).filter((item) => !item.read).length;

  const markAll = async () => {
    setBusy(true);
    setError('');
    try {
      await api.readNotifications();
      setItems((previous) => (previous ?? []).map((item) => ({ ...item, read: 1 })));
    } catch {
      setError('标记已读失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const openItem = async (item: Notification) => {
    setOpen(false);
    if (!item.read) {
      try {
        await api.readNotification(item.id);
        setItems((previous) => (previous ?? []).map((row) => (
          row.id === item.id ? { ...row, read: 1 } : row
        )));
      } catch {
        setError('标记已读失败');
      }
    }
    const link = item.link;
    if (link && link.startsWith('/app/')) navigate(link);
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        aria-label={unread > 0 ? `通知，${unread} 条未读` : '通知'}
        className="relative rounded-lg p-2 text-ink-soft transition hover:bg-ink/5 hover:text-ink"
        onClick={() => {
          setOpen((value) => !value);
          if (!open) void load();
        }}
      >
        <Bell size={17} />
        {unread > 0 ? (
          <span className="absolute -right-0.5 -top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-clay px-1 text-[9px] font-medium text-white">
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="absolute right-0 top-11 w-80 animate-fade-up overflow-hidden rounded-xl border border-ink/10 bg-white shadow-lift">
          <div className="flex items-center gap-2 border-b border-ink/8 px-4 py-3">
            <span className="text-[13px] font-medium">通知</span>
            <button
              onClick={() => void load()}
              disabled={busy}
              aria-label="刷新通知"
              className="rounded-md p-1 text-ink-faint transition hover:bg-ink/5 hover:text-ink disabled:opacity-50"
            >
              <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
            </button>
            <button
              className="ml-auto text-[12px] text-teal-600 hover:underline disabled:opacity-50"
              disabled={busy || unread === 0}
              onClick={() => void markAll()}
            >
              全部已读
            </button>
          </div>

          {error ? (
            <div className="border-b border-brick/10 bg-brick/5 px-4 py-2 text-[11.5px] text-brick">
              {error}
            </div>
          ) : null}

          <div className="max-h-80 overflow-auto">
            {busy && !items ? (
              <p className="flex items-center gap-2 px-4 py-8 text-[12px] text-ink-faint">
                <Loader2 size={13} className="animate-spin" /> 正在加载
              </p>
            ) : (items ?? []).length === 0 ? (
              <p className="px-4 py-8 text-center text-[12px] text-ink-faint">暂无通知</p>
            ) : (items ?? []).map((item) => (
              <button
                key={item.id}
                onClick={() => void openItem(item)}
                className={cn(
                  'block w-full border-b border-ink/5 px-4 py-3 text-left transition last:border-0 hover:bg-paper-warm/60',
                  item.read ? 'bg-white' : 'bg-teal-600/[0.03]',
                )}
              >
                <span className="flex items-center gap-2">
                  {!item.read ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-clay" /> : null}
                  <span className="text-[12.5px] font-medium">{item.title}</span>
                </span>
                <span className="mt-1 block text-[11.5px] leading-relaxed text-ink-soft">{item.body}</span>
                <span className="mt-1 block text-[10.5px] text-ink-faint">{timeAgo(item.created_at)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
