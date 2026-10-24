import { useEffect, useState } from 'react';

/**
 * 未保存内容离开守卫：
 * - beforeunload 覆盖刷新、关闭标签；
 * - 捕获阶段拦截同源内部链接，覆盖应用内路由跳转；
 * - 浏览器前进/后退无法取消，依赖章节本地草稿在返回时恢复。
 */
export function useUnsavedGuard(enabled: boolean): {
  pendingHref: string | null;
  cancel: () => void;
} {
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setPendingHref(null);
      return;
    }

    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented
        || event.button !== 0
        || event.metaKey
        || event.ctrlKey
        || event.shiftKey
        || event.altKey
      ) return;

      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a');
      if (!anchor) return;
      if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;

      const rawHref = anchor.getAttribute('href');
      if (!rawHref || rawHref.startsWith('#')) return;

      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;

      const next = `${url.pathname}${url.search}${url.hash}`;
      const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (next === current) return;

      event.preventDefault();
      event.stopPropagation();
      setPendingHref(next);
    };

    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [enabled]);

  return {
    pendingHref,
    cancel: () => setPendingHref(null),
  };
}