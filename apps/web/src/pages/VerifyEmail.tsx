import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CircleAlert, Check, Loader2 } from 'lucide-react';
import { api } from '../lib/api';

// React StrictMode 会重复执行 effect；令牌只能用一次，必须保证只提交一次
let verifyAttempted = false;

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [status, setStatus] = useState<'verifying' | 'success' | 'error'>('verifying');
  const [error, setError] = useState('');

  useEffect(() => {
    if (verifyAttempted) return;
    verifyAttempted = true;
    if (!token) {
      setStatus('error');
      setError('链接不完整，请从邮件中重新打开');
      return;
    }
    api.verifyEmail(token)
      .then(() => setStatus('success'))
      .catch((caught: unknown) => {
        setStatus('error');
        setError(caught instanceof Error ? caught.message : '验证失败，请重新发送验证邮件');
      });
  }, [token]);

  return (
    <div className="flex min-h-screen items-center justify-center px-6 py-14">
      <div className="w-full max-w-sm animate-fade-up rounded-2xl border border-ink/8 bg-white/70 p-6">
        {status === 'verifying' ? (
          <div className="flex items-center gap-3 text-[13.5px] text-ink-soft">
            <Loader2 size={16} className="animate-spin text-teal-700" />
            正在验证邮箱…
          </div>
        ) : status === 'success' ? (
          <>
            <span className="grid h-10 w-10 place-items-center rounded-full bg-moss/12 text-moss">
              <Check size={18} />
            </span>
            <h1 className="mt-4 font-serif text-[24px] leading-tight tracking-tight">邮箱已验证</h1>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">
              后续的密码重置与重要通知会发送到这个邮箱。
            </p>
            <Link
              to="/app"
              className="mt-5 inline-flex h-10 items-center rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500"
            >
              进入工作台
            </Link>
          </>
        ) : (
          <>
            <span className="grid h-10 w-10 place-items-center rounded-full bg-brick/10 text-brick">
              <CircleAlert size={18} />
            </span>
            <h1 className="mt-4 font-serif text-[24px] leading-tight tracking-tight">验证失败</h1>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">{error || '链接无效或已过期。'}</p>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">
              登录后可在「设置 → 账户」重新发送验证邮件。
            </p>
            <Link
              to="/login"
              className="mt-5 inline-flex h-10 items-center rounded-xl border border-ink/12 bg-white px-4 text-[13px] text-ink transition hover:border-teal-500/40"
            >
              去登录
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
