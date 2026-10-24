import * as Sentry from '@sentry/react';

/**
 * 前端错误监控：未配置 VITE_SENTRY_DSN 时完全不初始化。
 * 只上报错误与堆栈，不采集正文、localStorage 内容或用户输入。
 */

export function scrubEvent(event: Sentry.ErrorEvent): void {
  delete event.request;
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs
      .filter((crumb) => {
        const text = JSON.stringify(crumb.data ?? {});
        return !/prompt|content|authorization|cookie|apikey|token/i.test(text);
      })
      .slice(-30);
  }
  if (event.extra) {
    for (const key of Object.keys(event.extra)) {
      if (/prompt|content|body|authorization|cookie|key|token/i.test(key)) event.extra[key] = '[redacted]';
      else if (typeof event.extra[key] === 'string' && (event.extra[key] as string).length > 500) {
        event.extra[key] = `${(event.extra[key] as string).slice(0, 200)}…`;
      }
    }
  }
}

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: (import.meta.env.VITE_RELEASE as string | undefined) ?? 'dev',
    tracesSampleRate: 0.1,
    // Sentry v11 默认不采集 PII；beforeSend 再做一次兜底剥离
    beforeSend(event) {
      scrubEvent(event);
      return event;
    },
    beforeBreadcrumb(breadcrumb) {
      const text = JSON.stringify(breadcrumb.data ?? {});
      return /prompt|content|authorization|cookie|apikey|token/i.test(text) ? null : breadcrumb;
    },
  });
}
