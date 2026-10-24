import { useState } from 'react';
import { Check, MailCheck, Loader2, X } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';

/** 邮箱未验证横幅：提醒用户验证，否则找回密码、支付收据与任务完成邮件会静默失败。 */
export function EmailVerificationBanner() {
  const { user, refresh } = useAuth();
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  if (!user || user.emailVerified || dismissed) return null;

  const resend = async () => {
    setSending(true);
    setMessage('');
    setError('');
    try {
      const result = await api.resendVerification();
      if (result.alreadyVerified) {
        await refresh();
        return;
      }
      setMessage('验证邮件已发送，请查收（也检查一下垃圾箱）');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '发送失败，请稍后重试');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="border-b border-clay/20 bg-clay/[0.06]">
      <div className="mx-auto flex max-w-[1480px] flex-wrap items-center gap-2 px-6 py-2.5 text-[12px] text-clay">
        <MailCheck size={14} className="shrink-0" />
        <span>邮箱尚未验证：找回密码、支付收据与任务完成邮件可能收不到。</span>
        <button
          onClick={() => void resend()}
          disabled={sending}
          className="inline-flex items-center gap-1 rounded-lg border border-clay/30 bg-white/70 px-2.5 py-1 text-[11.5px] transition hover:bg-white disabled:opacity-50"
        >
          {sending ? <Loader2 size={11} className="animate-spin" /> : <MailCheck size={11} />}
          重发验证邮件
        </button>
        <button
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1 rounded-lg border border-clay/30 bg-white/70 px-2.5 py-1 text-[11.5px] transition hover:bg-white"
        >
          <Check size={11} /> 已验证，刷新状态
        </button>
        {message ? <span className="text-moss" role="status">{message}</span> : null}
        {error ? <span className="text-brick" role="alert">{error}</span> : null}
        <button
          onClick={() => setDismissed(true)}
          aria-label="关闭邮箱验证提醒"
          className="ml-auto rounded-lg p-1 text-clay/70 transition hover:bg-white/60 hover:text-clay"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
