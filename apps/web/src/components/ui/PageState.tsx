import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Loader2, RefreshCw } from 'lucide-react';

/** 首屏加载：只负责「正在加载」，避免各页面重复写 spinner。 */
export function PageLoading({ label = '加载中' }: { label?: string }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-6">
      <div className="flex items-center gap-2 text-[13px] text-ink-faint">
        <Loader2 size={16} className="animate-spin" />
        {label}
      </div>
    </div>
  );
}

/** 首屏错误：必须给出重试与返回入口，避免页面无限转圈。 */
export function PageError({
  title = '加载失败',
  message,
  onRetry,
  backTo = '/app',
  backLabel = '返回书架',
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  backTo?: string;
  backLabel?: string;
}) {
  return (
    <div className="mx-auto mt-10 max-w-lg px-6">
      <div className="rounded-2xl border border-brick/20 bg-white/70 p-8 text-center shadow-paper">
        <AlertTriangle size={26} className="mx-auto text-brick/80" />
        <h1 className="mt-3 font-serif text-[22px] leading-tight">{title}</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{message}</p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {onRetry ? (
            <button
              onClick={onRetry}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500"
            >
              <RefreshCw size={13} /> 重试
            </button>
          ) : null}
          <Link
            to={backTo}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-teal-500/40 hover:text-ink"
          >
            <ArrowLeft size={13} /> {backLabel}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** 空状态：有数据但为空时使用，避免用户面对空白页。 */
export function PageEmpty({
  title,
  description,
  backTo = '/app',
  backLabel = '返回书架',
  action,
}: {
  title: string;
  description?: string;
  backTo?: string;
  backLabel?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto mt-10 max-w-lg px-6">
      <div className="rounded-2xl border border-dashed border-ink/15 bg-white/40 px-8 py-14 text-center">
        <h1 className="font-serif text-[22px] leading-tight">{title}</h1>
        {description ? <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">{description}</p> : null}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {action}
          <Link
            to={backTo}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-4 text-[13px] text-ink-soft transition hover:border-teal-500/40 hover:text-ink"
          >
            <ArrowLeft size={13} /> {backLabel}
          </Link>
        </div>
      </div>
    </div>
  );
}
