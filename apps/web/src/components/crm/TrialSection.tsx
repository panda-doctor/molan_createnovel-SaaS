import { useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, Check, Loader2 } from 'lucide-react';
import { api } from '../../lib/api';

const TRUST_POINTS = [
  '14 天完整功能试用，无需信用卡',
  '导入现有线索与客户表，不丢历史记录',
  '数据可随时导出，不锁定供应商',
];

export function TrialSection() {
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [name, setName] = useState('');
  const [status, setStatus] = useState<'idle' | 'submitting' | 'done'>('idle');
  const [duplicated, setDuplicated] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === 'submitting') return;

    setError('');
    setStatus('submitting');
    try {
      const result = await api.createLead({ email: email.trim(), company, name });
      setDuplicated(Boolean(result.duplicated));
      setStatus('done');
    } catch (submitError) {
      // 后端已做限流与格式校验，这里直接把可读提示透传给用户
      setError(submitError instanceof Error ? submitError.message : '提交失败，请稍后重试');
      setStatus('idle');
    }
  }

  return (
    <section id="trial" className="scroll-mt-20 bg-teal-700 px-6 py-16 text-paper sm:py-20">
      <div className="mx-auto grid max-w-6xl items-center gap-10 lg:grid-cols-[1fr_1fr]">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-paper/55">免费试用</p>
          <h2 className="mt-3 font-serif text-[30px] leading-tight tracking-tight sm:text-[34px]">
            把下一条线索，
            <br />
            交给一条跑得动的管道
          </h2>
          <p className="mt-4 max-w-lg text-[14px] leading-[1.9] text-paper/70">
            留下工作邮箱，我们会开通试用账号，并附上一份按你的销售阶段定制的导入模板。
          </p>

          <ul className="mt-7 space-y-2.5">
            {TRUST_POINTS.map((point) => (
              <li key={point} className="flex items-start gap-2 text-[13px] text-paper/75">
                <Check size={15} className="mt-0.5 shrink-0 text-paper/60" />
                {point}
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-2xl bg-white p-6 text-ink shadow-lift sm:p-7">
          {status === 'done' ? (
            <div className="flex min-h-[268px] flex-col items-center justify-center text-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-moss/12 text-moss">
                <Check size={22} />
              </span>
              <h3 className="mt-4 font-serif text-[20px]">{duplicated ? '这个邮箱已经登记过了' : '登记成功'}</h3>
              <p className="mt-2 max-w-xs text-[13px] leading-relaxed text-ink-soft">
                {duplicated
                  ? '我们此前已收到同一邮箱的申请，无需重复提交，稍后会联系你。'
                  : '我们会在 1 个工作日内联系你，并发送试用账号与导入模板。'}
              </p>
              <p className="mt-4 rounded-full bg-paper-deep px-3 py-1 text-[12px] text-ink-soft">{email}</p>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={submit} noValidate>
              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="lead-email">
                  工作邮箱
                </label>
                <input
                  id="lead-email"
                  type="email"
                  required
                  className="field"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@company.com"
                  autoComplete="email"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="lead-company">
                    公司
                  </label>
                  <input
                    id="lead-company"
                    className="field"
                    value={company}
                    onChange={(event) => setCompany(event.target.value)}
                    placeholder="选填"
                    maxLength={60}
                    autoComplete="organization"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="lead-name">
                    称呼
                  </label>
                  <input
                    id="lead-name"
                    className="field"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="选填"
                    maxLength={24}
                    autoComplete="name"
                  />
                </div>
              </div>

              {error ? (
                <p role="alert" className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12.5px] text-brick">
                  {error}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={status === 'submitting'}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-teal-600 text-[14.5px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {status === 'submitting' ? <Loader2 size={16} className="animate-spin" /> : null}
                {status === 'submitting' ? '提交中' : '申请免费试用'}
                {status === 'idle' ? <ArrowRight size={15} /> : null}
              </button>

              <p className="text-center text-[11.5px] leading-relaxed text-ink-faint">
                提交即表示同意我们通过该邮箱与你联系，不会用于其他用途。
              </p>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
