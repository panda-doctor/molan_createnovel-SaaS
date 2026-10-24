import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, Compass } from 'lucide-react';

/** 404：公共路由与 /app 未匹配都落到这里，不再静默跳回首页。 */
export default function NotFound() {
  const location = useLocation();

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center px-6 py-16 text-center">
      <span className="grid h-14 w-14 place-items-center rounded-2xl bg-teal-600/10 text-teal-700">
        <Compass size={26} />
      </span>
      <p className="mt-5 font-serif text-[42px] leading-none text-ink">404</p>
      <h1 className="mt-3 font-serif text-[22px] leading-tight">这一页不在书里</h1>
      <p className="mt-2 max-w-md text-[13px] leading-relaxed text-ink-soft">
        地址可能拼错了，或者这本书/这一章已经被删除。
        <span className="mt-1 block break-all font-mono text-[11.5px] text-ink-faint">{location.pathname}</span>
      </p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-2">
        <Link
          to="/"
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white transition hover:bg-teal-500"
        >
          返回首页
        </Link>
        <Link
          to="/app"
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-ink/12 bg-white/70 px-4 text-[13.5px] text-ink-soft transition hover:border-teal-500/40 hover:text-ink"
        >
          <ArrowLeft size={14} /> 返回书架
        </Link>
      </div>
    </div>
  );
}
