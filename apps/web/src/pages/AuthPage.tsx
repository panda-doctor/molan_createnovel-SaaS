import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff, Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { ApiError } from '../lib/api';
import { cn } from '../lib/format';

/**
 * 生成硬门槛：与 packages/engine/src/constants.ts 同源，是产品的真实口径。
 * 这里只陈列规则本身 —— 不再展示"第 12 章 字数 2,246"这类没有真实接口支撑的样例数据。
 */
const GATE_RULES = [
  { label: '字数（去空白）', value: '1800–2800' },
  { label: 'AI 套话', value: '全章 ≤ 3' },
  { label: '禁意象', value: '为 0' },
  { label: '引号外「我」', value: '为 0' },
];

/** 与服务端 zod 同口径（apps/api/src/routes/auth.ts:45-52）：前端先拦一次，省掉一次往返。 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^1[3-9]\d{9}$/;

type FieldKey = 'email' | 'password' | 'phone' | 'name';

function TextField({
  id, label, value, onChange, placeholder, hint, error, type = 'text', autoComplete,
  autoFocus, inputMode, maxLength, inputRef, trailing, onBlur,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  error?: string;
  type?: string;
  autoComplete?: string;
  autoFocus?: boolean;
  inputMode?: 'tel' | 'numeric';
  maxLength?: number;
  inputRef?: React.Ref<HTMLInputElement>;
  trailing?: ReactNode;
  onBlur?: () => void;
}) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          ref={inputRef}
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          inputMode={inputMode}
          maxLength={maxLength}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            'field',
            trailing && 'pr-11',
            error && 'border-brick/40 focus:border-brick/60 focus:ring-brick/15',
          )}
        />
        {trailing}
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-[11.5px] leading-relaxed text-brick">{error}</p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-[11px] leading-relaxed text-ink-faint">{hint}</p>
      ) : null}
    </div>
  );
}

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { from?: string } | null;
  const from = state?.from?.startsWith('/app') ? state.from : '/app';
  const isRegister = mode === 'register';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [revealPassword, setRevealPassword] = useState(false);
  const [banner, setBanner] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  const clearFieldError = (key: FieldKey) =>
    setFieldErrors((previous) => (previous[key] ? { ...previous, [key]: undefined } : previous));

  const validate = (): boolean => {
    const next: Partial<Record<FieldKey, string>> = {};
    if (!EMAIL_RE.test(email.trim())) next.email = '邮箱格式不正确';
    if (password.length < 8) next.password = '密码至少 8 位';
    if (isRegister) {
      if (!PHONE_RE.test(phone)) next.phone = '请输入 11 位手机号';
      if (name.trim().length > 24) next.name = '笔名最多 24 个字符';
    }
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBanner('');
    if (!validate()) return;
    setLoading(true);
    try {
      if (isRegister) {
        await register(email.trim(), password, name.trim() || email.trim().split('@')[0], phone);
      } else {
        await login(email.trim(), password);
      }
      navigate(from, { replace: true });
    } catch (caught) {
      if (caught instanceof ApiError) {
        setBanner(caught.message);
        // 401 多为密码打错：保留邮箱、清空密码并聚焦，省一次手动清空
        if (caught.status === 401 && !isRegister) {
          setPassword('');
          setRevealPassword(false);
          passwordRef.current?.focus();
        }
      } else {
        setBanner('网络异常，请稍后再试');
      }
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

        <div className="relative mt-auto max-w-[31rem]">
          {/* 中文引文写成整行：JSX 会把跨行文本折成空格，中文里会多出一个明显间隙 */}
          <p className="font-serif text-[27px] leading-[1.7] tracking-tight text-pretty">
            “第三百章还在用第一〇章的语气说话，这才是长篇真正难的地方。”
          </p>
          <p className="mt-6 text-[13.5px] leading-[1.9] text-paper/60 text-pretty">
            设定卡负责一致，质量门负责底线，改稿台负责最后一公里。三件事分开做，才可能日更。
          </p>

          <div className="mt-10 rounded-xl border border-paper/15 bg-paper/[0.04] px-4 py-3.5 backdrop-blur-xs">
            <p className="text-[10.5px] uppercase tracking-[0.2em] text-paper/45">生成硬门槛</p>
            <dl className="mt-3.5 space-y-2.5">
              {GATE_RULES.map((rule) => (
                <div key={rule.label} className="flex items-center gap-3 text-[12.5px]">
                  <dt className="shrink-0 text-paper/55">{rule.label}</dt>
                  <span className="h-px flex-1 bg-paper/15" aria-hidden />
                  <dd className="shrink-0 font-serif text-[14.5px] tabular-nums text-paper/90">{rule.value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3.5 text-[10.5px] leading-relaxed text-paper/35">
              四条中任意一条不过，本章自动重写，最多两轮。
            </p>
          </div>
        </div>

        <div className="relative mt-12 flex items-center gap-3">
          <span className="grid h-7 w-7 rotate-[-6deg] place-items-center rounded-[3px] border border-paper/25 font-serif text-[13px] text-paper/55">
            墨
          </span>
          <span className="text-[11.5px] tracking-[0.06em] text-paper/40">© 2026 墨阑 · 长篇创作工作台</span>
        </div>
      </aside>

      <main className="flex items-center justify-center px-6 py-14">
        <div className="w-full max-w-sm animate-fade-up">
          <p className="label">{isRegister ? '创建工作台' : '欢迎回来'}</p>
          <h1 className="mt-3 font-serif text-[31px] leading-[1.25] tracking-tight text-balance">
            {isRegister ? '从一句设定开始' : '继续你的第一卷'}
          </h1>
          <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-soft text-pretty">
            {isRegister
              ? '注册即开始 14 天试用；未绑定 Key 时可用演示模式走完整流程。'
              : '用注册邮箱登录，会话保持 14 天。'}
          </p>

          {/* noValidate：统一走下面的中文行内校验。否则浏览器会用自己的气泡抢在 submit 之前拦截
              （type=email 不合法时 onSubmit 根本不触发），提示语言与文案都不受控。 */}
          <form className="mt-8 space-y-4" onSubmit={submit} aria-busy={loading} noValidate>
            <TextField
              id="email"
              label="邮箱"
              type="email"
              value={email}
              onChange={(value) => { setEmail(value); clearFieldError('email'); }}
              onBlur={() => {
                if (email && !EMAIL_RE.test(email.trim())) {
                  setFieldErrors((previous) => ({ ...previous, email: '邮箱格式不正确' }));
                }
              }}
              placeholder="you@example.com"
              autoComplete="email"
              autoFocus
              error={fieldErrors.email}
            />

            {isRegister ? (
              <TextField
                id="phone"
                label="手机号"
                type="tel"
                inputMode="tel"
                maxLength={11}
                value={phone}
                onChange={(value) => { setPhone(value.replace(/\D/g, '')); clearFieldError('phone'); }}
                placeholder="11 位手机号"
                autoComplete="tel"
                hint="仅做格式与唯一校验，不发送短信"
                error={fieldErrors.phone}
              />
            ) : null}

            <TextField
              id="password"
              label="密码"
              type={revealPassword ? 'text' : 'password'}
              value={password}
              onChange={(value) => { setPassword(value); clearFieldError('password'); }}
              placeholder="至少 8 位"
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              inputRef={passwordRef}
              hint={isRegister ? '至少 8 位；建议字母与数字混排' : undefined}
              error={fieldErrors.password}
              trailing={(
                <button
                  type="button"
                  onClick={() => setRevealPassword((value) => !value)}
                  aria-label={revealPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={revealPassword}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ink-faint transition hover:bg-ink/5 hover:text-ink"
                >
                  {revealPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              )}
            />

            {isRegister ? (
              <TextField
                id="name"
                label="笔名（选填）"
                value={name}
                onChange={(value) => { setName(value); clearFieldError('name'); }}
                placeholder="例如：林舟"
                autoComplete="nickname"
                maxLength={24}
                hint="留空则用邮箱前缀作为笔名，之后可在设置里修改"
                error={fieldErrors.name}
              />
            ) : (
              <p className="text-right">
                <Link to="/forgot-password" className="text-[12px] text-ink-soft transition hover:text-teal-700">
                  忘记密码？
                </Link>
              </p>
            )}

            {isRegister ? (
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

            {banner ? (
              <p role="alert" className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12.5px] leading-relaxed text-brick">
                {banner}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={loading || (isRegister && !agreed)}
              title={isRegister && !agreed ? '请先勾选《用户协议》与《隐私政策》' : undefined}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-600 text-[14.5px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? <Loader2 size={16} className="animate-spin" /> : null}
              {isRegister ? '创建账号' : '登录'}
              {!loading ? <ArrowRight size={15} /> : null}
            </button>
          </form>

          <p className="mt-5 text-center text-[13px] text-ink-soft">
            {isRegister ? (
              <>已有账号？<Link to="/login" state={{ from }} className="text-teal-700 hover:underline">直接登录</Link></>
            ) : (
              <>还没有账号？<Link to="/register" state={{ from }} className="text-teal-700 hover:underline">现在创建</Link></>
            )}
          </p>
        </div>
      </main>
    </div>
  );
}