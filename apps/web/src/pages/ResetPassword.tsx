import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Loader2 } from 'lucide-react';
import { api } from '../lib/api';

export default function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (password.length < 8) {
      setError('密码至少 8 位');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setLoading(true);
    try {
      await api.resetPassword(token, password);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '重置失败，请重新申请');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-6 py-14">
      <div className="w-full max-w-sm animate-fade-up">
        {done ? (
          <div className="rounded-2xl border border-ink/8 bg-white/70 p-6">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-moss/12 text-moss">
              <Check size={18} />
            </span>
            <h1 className="mt-4 font-serif text-[24px] leading-tight tracking-tight">密码已更新</h1>
            <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">
              其他设备上的登录状态已失效，请用新密码重新登录。
            </p>
            <Link
              to="/login"
              className="mt-5 inline-flex h-10 items-center rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500"
            >
              去登录
            </Link>
          </div>
        ) : (
          <>
            <p className="label">重置密码</p>
            <h1 className="mt-3 font-serif text-[28px] leading-tight tracking-tight">设置新密码</h1>

            {!token ? (
              <div className="mt-6 rounded-xl border border-brick/20 bg-brick/5 px-4 py-3 text-[13px] text-brick">
                链接不完整，请回到
                <Link to="/forgot-password" className="mx-1 underline">忘记密码</Link>
                重新申请。
              </div>
            ) : (
              <form className="mt-7 space-y-4" onSubmit={submit}>
                <div>
                  <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="password">新密码</label>
                  <input
                    id="password"
                    type="password"
                    required
                    minLength={8}
                    className="field"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="至少 8 位"
                    autoComplete="new-password"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="confirm">确认新密码</label>
                  <input
                    id="confirm"
                    type="password"
                    required
                    minLength={8}
                    className="field"
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    placeholder="再输入一次"
                    autoComplete="new-password"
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
                  {loading ? '提交中' : '更新密码'}
                </button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
