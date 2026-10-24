import type { Express } from 'express';
import * as Sentry from '@sentry/node';
import { config } from './config';

/**
 * Sentry 接入：未配置 DSN 时全部降级为 no-op，测试与本地不产生外部请求。
 * 硬性约束：不采集 PII（请求体、Cookie、Header、prompt、正文），只保留 requestId 与版本。
 */

let initialized = false;

/** 暴露给单测：确认请求体、Cookie、超长文本都被剥离。 */
export function scrubEvent<T extends object>(event: T): T {
  const target = event as unknown as Record<string, unknown>;
  const request = target.request as Record<string, unknown> | undefined;
  if (request) {
    request.data = undefined;
    request.cookies = undefined;
    request.headers = undefined;
    request.query_string = undefined;
  }

  if (Array.isArray(target.breadcrumbs)) {
    target.breadcrumbs = target.breadcrumbs
      .filter((crumb) => {
        const text = JSON.stringify((crumb as Record<string, unknown>)?.data ?? {});
        return !/prompt|content|authorization|cookie|apikey|token/i.test(text);
      })
      .slice(-30);
  }

  const extra = target.extra as Record<string, unknown> | undefined;
  if (extra) {
    for (const key of Object.keys(extra)) {
      const value = extra[key];
      if (typeof value === 'string' && value.length > 500) extra[key] = `${value.slice(0, 200)}…`;
      if (/prompt|content|body|authorization|cookie|key/i.test(key)) extra[key] = '[redacted]';
    }
  }
  return event as T;
}

export function initObservability(): void {
  if (initialized || !config.sentryDsn) return;
  Sentry.init({
    dsn: config.sentryDsn,
    environment: config.nodeEnv,
    release: config.release,
    tracesSampleRate: config.sentryTracesSampleRate,
    // Sentry v11 默认不采集 PII（IP/Cookie/请求体）；再用 beforeSend 做一层兜底剥离
    beforeSend(event) {
      return scrubEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      const text = JSON.stringify(breadcrumb.data ?? {});
      return /prompt|content|authorization|cookie|apikey|token/i.test(text) ? null : breadcrumb;
    },
  });
  initialized = true;
}

export function sentryEnabled(): boolean {
  return initialized;
}

export function sentryStatus(): { configured: boolean; initialized: boolean } {
  return { configured: Boolean(config.sentryDsn), initialized };
}

export function captureException(error: unknown, context: Record<string, string | number | undefined> = {}): void {
  if (!initialized) return;
  Sentry.withScope((scope) => {
    for (const [key, value] of Object.entries(context)) {
      if (value !== undefined) scope.setTag(key, String(value));
    }
    scope.setTag('service', 'molan-api');
    Sentry.captureException(error);
  });
}

export function setupSentryErrorHandler(app: Express): void {
  if (!initialized) return;
  Sentry.setupExpressErrorHandler(app);
}

/** 定时任务监控：Sentry 未启用时直接执行，不改变业务语义。 */
export async function withMonitor<T>(slug: string, task: () => Promise<T> | T): Promise<T> {
  if (!initialized) return task();
  const checkInId = Sentry.captureCheckIn({ monitorSlug: slug, status: 'in_progress' });
  try {
    const result = await task();
    Sentry.captureCheckIn({ checkInId, monitorSlug: slug, status: 'ok' });
    return result;
  } catch (error) {
    Sentry.captureCheckIn({ checkInId, monitorSlug: slug, status: 'error' });
    throw error;
  }
}
