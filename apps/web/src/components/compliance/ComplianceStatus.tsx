import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BadgeCheck, FileCheck2, Loader2, MailCheck, RefreshCw, ShieldCheck, TriangleAlert,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../hooks/useAuth';

function formatDate(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('zh-CN') : '';
}

/** 合规状态中心：把邮箱、协议、AI 标识、审核与数据权利收拢到一处。 */
export function ComplianceStatus() {
  const { user, refresh } = useAuth();
  const [busy, setBusy] = useState<'mail' | 'terms' | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  if (!user) return null;

  const resend = async () => {
    setBusy('mail');
    setMessage('');
    setError('');
    try {
      const result = await api.resendVerification();
      if (result.alreadyVerified) {
        await refresh();
        setMessage('邮箱已验证，状态已刷新。');
      } else {
        setMessage('验证邮件已发送，请查收（也检查一下垃圾箱）。');
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '发送失败，请稍后重试');
    } finally {
      setBusy(null);
    }
  };

  const moderationOff = user.moderationProvider === 'off';
  const moderationDegraded = !moderationOff && user.moderationConfigured === false;
  const moderationOn = !moderationOff && !moderationDegraded;
  const moderationLabel = user.moderationProvider === 'aliyun'
    ? '阿里云'
    : user.moderationProvider === 'keyword'
      ? '关键词'
      : '未开启';

  const acceptTerms = async () => {
    setBusy('terms');
    setMessage('');
    setError('');
    try {
      await api.acceptTerms();
      await refresh();
      setMessage('已记录对当前协议的同意。');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '补签失败，请稍后重试');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <div className="flex items-center gap-2">
            <MailCheck size={16} className="text-teal-700" />
            <h2 className="text-[14px] font-medium">邮箱验证</h2>
            <span className={`chip ml-auto ${user.emailVerified
              ? 'border-moss/25 bg-moss/10 text-moss'
              : 'border-clay/25 bg-clay/10 text-clay'}`}>
              {user.emailVerified ? '已验证' : '待验证'}
            </span>
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
            {user.emailVerified
              ? '验证通过，可接收找回密码、支付收据与任务完成邮件。'
              : '未验证时仍可创作，但找回密码、支付收据与任务完成邮件可能无法送达。'}
          </p>
          {!user.emailVerified ? (
            <button
              onClick={() => void resend()}
              disabled={busy !== null}
              className="mt-3 inline-flex h-8 items-center gap-1.5 rounded-lg border border-clay/30 bg-white/70 px-2.5 text-[12px] text-clay transition hover:bg-white disabled:opacity-50"
            >
              {busy === 'mail' ? <Loader2 size={12} className="animate-spin" /> : <MailCheck size={12} />}
              重发验证邮件
            </button>
          ) : null}
        </section>

        <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <div className="flex items-center gap-2">
            <FileCheck2 size={16} className="text-teal-700" />
            <h2 className="text-[14px] font-medium">协议同意</h2>
            <span className={`chip ml-auto ${user.termsAcceptedAt
              ? 'border-moss/25 bg-moss/10 text-moss'
              : 'border-clay/25 bg-clay/10 text-clay'}`}>
              {user.termsAcceptedAt ? '已同意' : '待补签'}
            </span>
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
            {user.termsAcceptedAt
              ? `已于 ${formatDate(user.termsAcceptedAt)} 同意《用户协议》与《隐私政策》。`
              : '这是历史账号：注册时尚未记录协议同意时间，可在这里补签。'}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Link to="/terms" className="text-[11.5px] text-teal-700 hover:underline">用户协议</Link>
            <Link to="/privacy" className="text-[11.5px] text-teal-700 hover:underline">隐私政策</Link>
            <Link to="/content-policy" className="text-[11.5px] text-teal-700 hover:underline">内容规范</Link>
            {!user.termsAcceptedAt ? (
              <button
                onClick={() => void acceptTerms()}
                disabled={busy !== null}
                className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-600 px-2.5 text-[12px] font-medium text-white transition hover:bg-teal-500 disabled:opacity-50"
              >
                {busy === 'terms' ? <Loader2 size={12} className="animate-spin" /> : null}
                补签当前协议
              </button>
            ) : null}
          </div>
        </section>

        <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <div className="flex items-center gap-2">
            <BadgeCheck size={16} className="text-teal-700" />
            <h2 className="text-[14px] font-medium">AI 标识</h2>
            <span className="chip ml-auto border-teal-600/25 bg-teal-600/10 text-teal-700">
              {user.aiLabelVersion ?? 'aigc-v1'}
            </span>
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
            导出 TXT / DOCX 会带显式 AI 辅助声明、机器可读标识与模型版本；章节生成时同步留痕。
          </p>
          <p className="mt-2 text-[11.5px] text-ink-faint">
            标识版本由服务端统一维护，前端与导出共用同一版本号。
          </p>
        </section>

        <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-teal-700" />
            <h2 className="text-[14px] font-medium">内容审核</h2>
            <span className={`chip ml-auto ${moderationOn
              ? 'border-moss/25 bg-moss/10 text-moss'
              : 'border-clay/25 bg-clay/10 text-clay'}`}>
              {moderationOff ? '未开启' : moderationDegraded ? '降级运行' : `已开启 · ${moderationLabel}`}
            </span>
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
            {moderationOff
              ? '当前环境未开启机器审核，请仅在内测或演示环境使用，不要直接对外发布。'
              : moderationDegraded
                ? '审核服务配置不完整，已降级为关键词审核；命中时仍会阻断并记录分类。'
                : '输入与模型输出都会经过审核；命中时只展示分类与处理建议，不展示原文。'}
            人工打回原因会出现在工作台审稿面板。
          </p>
          <Link to="/content-policy" className="mt-3 inline-flex text-[11.5px] text-teal-700 hover:underline">
            查看内容规范
          </Link>
        </section>
      </div>

      <section className="rounded-2xl border border-ink/8 bg-white/70 p-5">
        <div className="flex items-center gap-2">
          <RefreshCw size={15} className="text-teal-700" />
          <h2 className="text-[14px] font-medium">数据权利</h2>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
          可随时导出全部数据（JSON），或注销账号并删除全部内容；删除书籍会级联删除章节与版本。
        </p>
        <Link
          to="/app/settings"
          className="mt-3 inline-flex h-8 items-center rounded-lg border border-ink/12 bg-white px-2.5 text-[12px] text-ink-soft transition hover:border-teal-500/40"
        >
          前往设置管理数据
        </Link>
      </section>

      {message ? <p role="status" className="rounded-lg border border-moss/20 bg-moss/5 px-3 py-2 text-[12px] text-moss">{message}</p> : null}
      {error ? (
        <p role="alert" className="flex items-center gap-1.5 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
          <TriangleAlert size={13} /> {error}
        </p>
      ) : null}
    </div>
  );
}
