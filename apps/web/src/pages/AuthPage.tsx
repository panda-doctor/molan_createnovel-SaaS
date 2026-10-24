import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { ApiError } from '../lib/api';

const DEMO_EMAIL = 'demo@molan.app';
const DEMO_PASSWORD = 'demo1234';

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { from?: string } | null;
  const from = state?.from?.startsWith('/app') ? state.from : '/app';
  const showDemo = import.meta.env.DEV;
  const [email, setEmail] = useState(mode === 'login' && showDemo ? DEMO_EMAIL : '');
  const [password, setPassword] = useState(mode === 'login' && showDemo ? DEMO_PASSWORD : '');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'login') await login(email, password);
      else await register(email, password, name || email.split('@')[0], phone);
      navigate(from, { replace: true });
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '网络异常，请稍后再试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative hidden overflow-hidden bg-teal-800 px-14 py-16 text-paper lg:flex lg:flex-col">
        <div className="pointer-events-none absolute -left-24 top-24 h-72 w-72 rounded-full bg-teal-500/20 blur-3xl" />
        <div className="pointer-events-none absolute -right-16 bottom-10 h-80 w-80 rounded-full bg-clay/20 blur-3xl" />

        <Link to="/" className="relative flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-paper font-serif text-[16px] font-semibold text-teal-800">
            墨
          </span>
          <span className="text-[15px] font-semibold tracking-[0.1em]">墨阑</span>
        </Link>

        <div className="relative mt-auto max-w-md">
          <p className="font-serif text-[30px] leading-[1.55] tracking-tight">
            “第三百章还在用第一〇章的语气说话，
            <br />
            这才是长篇真正难的地方。”
          </p>
          <p className="mt-6 text-[13.5px] leading-relaxed text-paper/60">
            设定卡负责一致，质量门负责底线，改稿台负责最后一公里。
            三件事分开做，才可能日更。
          </p>

          <div className="mt-10 rounded-xl border border-paper/15 bg-paper/5 p-4 backdrop-blur-xs">
            <div className="flex items-center justify-between text-[11px] text-paper/50">
              <span>第 12 章 · 质量门</span>
              <span>已通过</span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-3 text-[12px]">
              {[
                { label: '字数', value: '2,246' },
                { label: 'AI 词', value: '1' },
                { label: '引号外我', value: '0' },
              ].map((item) => (
                <div key={item.label}>
                  <p className="text-paper/45">{item.label}</p>
                  <p className="mt-0.5 font-serif text-[19px]">{item.value}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <p className="relative mt-12 text-[11.5px] text-paper/40">© 2026 Molan Studio · 内部预览版</p>
      </aside>

      <main className="flex items-center justify-center px-6 py-14">
        <div className="w-full max-w-sm animate-fade-up">
          <p className="label">{mode === 'login' ? '欢迎回来' : '创建工作台'}</p>
          <h1 className="mt-3 font-serif text-[30px] leading-tight tracking-tight">
            {mode === 'login' ? '继续你的第一卷' : '从一句设定开始'}
          </h1>

          <form className="mt-8 space-y-4" onSubmit={submit}>
            {mode === 'register' ? (
              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="name">笔名</label>
                <input
                  id="name"
                  className="field"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如：林舟"
                  autoComplete="nickname"
                />
              </div>
            ) : null}

            {mode === 'register' ? (
              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="phone">手机号</label>
                <input
                  id="phone"
                  type="tel"
                  inputMode="numeric"
                  required
                  maxLength={11}
                  pattern="1[3-9][0-9]{9}"
                  className="field"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value.replace(/\D/g, ''))}
                  placeholder="11 位手机号"
                  autoComplete="tel"
                />
                <p className="mt-1.5 text-[11px] text-ink-faint">同一手机号仅可注册一个账号</p>
              </div>
            ) : null}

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

            <div>
              <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="password">密码</label>
              <input
                id="password"
                type="password"
                required
                minLength={8}
                className="field"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="至少 8 位"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              />
            </div>

            {mode === 'login' ? (
              <p className="text-right">
                <Link to="/forgot-password" className="text-[12px] text-ink-soft transition hover:text-teal-700">
                  忘记密码？
                </Link>
              </p>
            ) : null}

            {mode === 'register' ? (
              <label className="flex items-start gap-2 text-[12px] leading-relaxed text-ink-soft">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => setAgreed(event.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-teal-600"
                />
                <span>
                  我已阅读并同意
                  <a href="/terms" target="_blank" rel="noreferrer" className="mx-1 text-teal-700 hover:underline">《用户协议》</a>
                  与
                  <a href="/privacy" target="_blank" rel="noreferrer" className="mx-1 text-teal-700 hover:underline">《隐私政策》</a>
                </span>
              </label>
            ) : null}

            {error ? (
              <p className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12.5px] text-brick">{error}</p>
            ) : null}

            <button
              type="submit"
              disabled={loading || (mode === 'register' && !agreed)}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-600 text-[14.5px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : null}
              {mode === 'login' ? '登录' : '创建账号'}
              {!loading ? <ArrowRight size={15} /> : null}
            </button>
          </form>

          <p className="mt-5 text-center text-[13px] text-ink-soft">
            {mode === 'login' ? (
              <>还没有账号？<Link to="/register" state={{ from }} className="text-teal-700 hover:underline">现在创建</Link></>
            ) : (
              <>已有账号？<Link to="/login" state={{ from }} className="text-teal-700 hover:underline">直接登录</Link></>
            )}
          </p>

          {mode === 'login' && showDemo ? (
            <div className="mt-8 rounded-xl border border-ink/10 bg-white/60 px-4 py-3">
              <p className="text-[11.5px] text-ink-faint">演示账号（仅开发环境）</p>
              <p className="mt-1 font-mono text-[12.5px] text-ink">{DEMO_EMAIL} / {DEMO_PASSWORD}</p>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
