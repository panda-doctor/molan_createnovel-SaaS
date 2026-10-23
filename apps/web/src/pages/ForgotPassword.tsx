import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check, Loader2 } from 'lucide-react';
import { api } from '../lib/api';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.forgotPassword(email.trim());
      setSent(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '提交失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-6 py-14">
      <div className="w-full max-w-sm animate-fade-up">
        <Link to="/login" className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-soft hover:text-ink">
          <ArrowLeft size={14} /> 返回登录
        </Link>

        {sent ? (
          <div className="mt-8 rounded-2xl border border-ink/8 bg-white/70 p-6">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-moss/12 text-moss">
              <Check size={18} />
            </span>
            <h1 className="mt-4 font-serif text-[24px] leading-tight tracking-tight">请查收邮件</h1>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">
              如果该邮箱已注册，我们已发送一封包含重置链接的邮件（1 小时内有效）。
              没收到时请检查垃圾邮件，或稍后重新提交。
            </p>
            <Link to="/login" className="mt-5 inline-flex h-10 items-center rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500">
              返回登录
            </Link>
          </div>
        ) : (
          <>
            <p className="label mt-8">找回密码</p>
            <h1 className="mt-3 font-serif text-[28px] leading-tight tracking-tight">通过邮箱重置</h1>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">
              输入注册邮箱，我们会发送一次性重置链接。链接只能使用一次，1 小时后失效。
            </p>

            <form className="mt-7 space-y-4" onSubmit={submit}>
              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="email">邮箱</label>
                <input
                  id="email"
                  type="email"
                  required
                  className="field"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                />
              </div>

              {error ? (
                <p role="alert" className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12.5px] text-brick">{error}</p>
              ) : null}

              <button
                type="submit"
                disabled={loading}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-600 text-[14.5px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? <Loader2 size={16} className="animate-spin" /> : null}
                {loading ? '发送中' : '发送重置链接'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
