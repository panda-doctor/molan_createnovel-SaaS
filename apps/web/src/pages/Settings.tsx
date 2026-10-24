import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Check, Download, ExternalLink, KeyRound, Loader2, MailCheck, ShieldCheck, Trash2, TriangleAlert,
} from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { OrderHistory } from '../components/billing/OrderHistory';
import { UpgradeDialog } from '../components/billing/UpgradeDialog';
import { accountExportUrl, api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { formatNumber } from '../lib/format';

const PLAN_LABEL: Record<string, string> = { trial: '试用版', creator: '创作者', studio: '工作室' };

export default function Settings() {
  const { user, refresh, logout } = useAuth();
  const navigate = useNavigate();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [mailState, setMailState] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [notifyBusy, setNotifyBusy] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);

  const save = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.saveKey(key.trim());
      await refresh();
      setKey('');
      setMessage('已保存。密钥只在生成任务中解密，接口不会回显。');
    } catch (caught) {
      setError(String((caught as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api.testKey();
      setMessage(`连接正常（${result.latencyMs} ms）。DeepSeek 已接受该 Key。`);
    } catch (caught) {
      setError(String((caught as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (): Promise<boolean> => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.revokeKey();
      await refresh();
      setMessage('已撤销。撤销后生成将进入演示模式。');
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '撤销失败，请稍后重试');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const resendVerification = async () => {
    setMailState('');
    try {
      const result = await api.resendVerification();
      setMailState(result.alreadyVerified ? '邮箱已验证，无需重复发送。' : '验证邮件已发送，请查收（没收到时看看垃圾箱）。');
    } catch (caught) {
      setMailState(String((caught as Error).message));
    }
  };

  const toggleNotify = async () => {
    if (!user || notifyBusy) return;
    setNotifyBusy(true);
    setMailState('');
    try {
      const next = !user.emailNotifyJobs;
      await api.updatePreferences({ emailNotifyJobs: next });
      await refresh();
      setMailState(next ? '任务完成邮件已开启。' : '任务完成邮件已关闭，站内通知不受影响。');
    } catch (caught) {
      setMailState(String((caught as Error).message));
    } finally {
      setNotifyBusy(false);
    }
  };

  const removeAccount = async () => {
    setDeleteError('');
    setDeleting(true);
    try {
      await api.deleteAccount(deletePassword);
      await logout();
      navigate('/');
    } catch (caught) {
      setDeleteError(String((caught as Error).message));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-6 py-10">
      <p className="label">设置</p>
      <h1 className="mt-2 font-serif text-[28px] leading-tight tracking-tight">账户与密钥</h1>

      {!user?.hasKey ? (
        <div className="mt-5 flex items-start gap-3 rounded-xl border border-clay/25 bg-clay/[0.06] px-4 py-3">
          <TriangleAlert size={16} className="mt-0.5 shrink-0 text-clay" />
          <div className="text-[12.5px] leading-relaxed text-ink-soft">
            <p className="font-medium text-clay">当前为演示模式</p>
            <p className="mt-1">未绑定 DeepSeek Key 时，生成内容为固定演示稿，仅用于体验流程，不可用于投稿。</p>
          </div>
        </div>
      ) : null}

      <section className="mt-6 rounded-2xl border border-ink/8 bg-white/70 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound size={16} className="text-teal-700" />
              <h2 className="text-[15px] font-medium">DeepSeek API Key</h2>
              {user?.hasKey ? (
                <span className="chip border-moss/25 bg-moss/10 text-moss"><Check size={11} /> 已绑定</span>
              ) : (
                <span className="chip border-clay/25 bg-clay/10 text-clay">未绑定</span>
              )}
            </div>
            <p className="mt-2 max-w-xl text-[12.5px] leading-relaxed text-ink-soft">
              模型费用由你的 Key 直接结算给 DeepSeek，平台不代付、不抽成。Key 使用 AES-256-GCM 信封加密存储，
              只在生成任务的进程内解密；日志与错误上报均已脱敏。
            </p>
          </div>
          <a
            href="https://platform.deepseek.com/api_keys"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[12.5px] text-teal-700 hover:underline"
          >
            获取 Key <ExternalLink size={12} />
          </a>
        </div>

        {user?.hasKey ? (
          <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-ink/8 bg-paper/60 px-4 py-3">
            <span className="font-mono text-[13px]">{user.keyMasked}</span>
            <span className="text-[11.5px] text-ink-faint">更新于 {user.keyUpdatedAt?.slice(0, 10)}</span>
            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={test}
                disabled={busy}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 bg-white px-2.5 text-[12px] transition hover:border-teal-500/40 disabled:opacity-50"
              >
                {busy ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
                测试连接
              </button>
              <button
                onClick={() => setRevokeOpen(true)}
                disabled={busy}
                className="inline-flex h-8 items-center rounded-lg border border-brick/20 bg-white px-2.5 text-[12px] text-brick transition hover:bg-brick/5 disabled:opacity-50"
              >
                撤销
              </button>
            </div>
          </div>
        ) : null}

        <div className="mt-4">
          <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="apikey">
            {user?.hasKey ? '轮换 Key' : '绑定 Key'}
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="apikey"
              className="field flex-1 font-mono text-[13px]"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="sk-..."
              autoComplete="off"
              spellCheck={false}
            />
            <button
              onClick={save}
              disabled={busy || key.trim().length < 20}
              title={key.trim().length < 20 ? 'Key 至少需要 20 个字符' : '保存并加密存储'}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : null}
              保存
            </button>
          </div>
          <p className="mt-2 text-[11.5px] text-ink-faint">
            Key 仅用于本账号的生成请求。保存后可立即点"测试连接"验证。
          </p>
        </div>

        {message ? <p className="mt-3 rounded-lg border border-moss/20 bg-moss/5 px-3 py-2 text-[12px] text-moss">{message}</p> : null}
        {error ? <p className="mt-3 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{error}</p> : null}
      </section>

      <section className="mt-5 grid gap-5 sm:grid-cols-2">
        <div className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <h2 className="text-[14px] font-medium">账户</h2>
          <dl className="mt-3 space-y-2 text-[12.5px]">
            <div className="flex justify-between"><dt className="text-ink-faint">笔名</dt><dd>{user?.name}</dd></div>
            <div className="flex justify-between"><dt className="text-ink-faint">邮箱</dt><dd className="font-mono text-[12px]">{user?.email}</dd></div>
            <div className="flex justify-between">
              <dt className="text-ink-faint">手机号</dt>
              <dd className="font-mono text-[12px]">{user?.phone || '未绑定'}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-faint">当前方案</dt>
              <dd className="flex items-center gap-2">
                <span className="chip border-teal-600/25 bg-teal-600/[0.06] text-teal-700">
                  {PLAN_LABEL[user?.plan ?? 'trial']}
                </span>
                <button
                  onClick={() => setUpgradeOpen(true)}
                  className="text-[12px] text-teal-700 hover:underline"
                >
                  {user?.plan === 'trial' ? '升级' : '续费'}
                </button>
              </dd>
            </div>
            {user?.plan !== 'trial' && user?.planExpiresAt ? (
              <div className="flex justify-between">
                <dt className="text-ink-faint">方案到期</dt>
                <dd className="font-mono text-[12px]">{user.planExpiresAt.slice(0, 10)}</dd>
              </div>
            ) : null}
            {user?.plan === 'trial' ? (
              <div className="flex justify-between">
                <dt className="text-ink-faint">试用期</dt>
                <dd>
                  {user.trialExpired ? (
                    <span className="text-brick">已结束（仍可阅读、改稿、导出）</span>
                  ) : (
                    <span className="text-moss">剩余 {user.trialDaysLeft ?? 0} 天</span>
                  )}
                </dd>
              </div>
            ) : null}
            <div className="flex items-center justify-between">
              <dt className="text-ink-faint">邮箱验证</dt>
              <dd>
                {user?.emailVerified ? (
                  <span className="chip border-moss/25 bg-moss/10 text-moss"><Check size={11} /> 已验证</span>
                ) : (
                  <button
                    onClick={() => void resendVerification()}
                    className="inline-flex items-center gap-1 text-[12px] text-teal-700 hover:underline"
                  >
                    <MailCheck size={12} /> 未验证，发送邮件
                  </button>
                )}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-ink-faint">任务完成邮件</dt>
              <dd>
                <button
                  onClick={() => { void toggleNotify(); }}
                  disabled={notifyBusy}
                  className={user?.emailNotifyJobs
                    ? 'chip border-moss/25 bg-moss/10 text-moss'
                    : 'chip border-ink/12 bg-paper text-ink-faint'}
                >
                  {notifyBusy ? <Loader2 size={11} className="animate-spin" /> : null}
                  {user?.emailNotifyJobs ? '已开启' : '已关闭'}
                </button>
              </dd>
            </div>
            <div className="flex justify-between"><dt className="text-ink-faint">在写作品</dt><dd>{user?.bookCount ?? 0} 本</dd></div>
            <div className="flex justify-between"><dt className="text-ink-faint">近 30 天调用</dt><dd>{formatNumber(user?.usage.calls ?? 0)} 次</dd></div>
            <div className="flex justify-between"><dt className="text-ink-faint">输出字符</dt><dd>{formatNumber(user?.usage.outputChars ?? 0)}</dd></div>
          </dl>
          <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
            用量口径：近 30 天调用为生成/改写成功请求数；输出字符按模型返回内容计，不含失败重试。
          </p>
          {mailState ? <p className="mt-2 text-[11.5px] leading-relaxed text-ink-faint">{mailState}</p> : null}
          <button onClick={() => void logout()} className="mt-4 text-[12.5px] text-ink-soft hover:text-brick">退出登录</button>
        </div>

        <div className="rounded-2xl border border-ink/8 bg-white/70 p-5">
          <h2 className="text-[14px] font-medium">数据与隐私</h2>
          <ul className="mt-3 space-y-2 text-[12px] leading-relaxed text-ink-soft">
            <li>正文、设定卡与版本记录存放在你自己的数据库实例中。</li>
            <li>导出为标准 TXT，不加水印、不做二次分发。</li>
            <li>删除书籍会级联删除章节与版本，不可恢复。</li>
            <li>可随时导出全部数据（JSON），或注销账号并删除全部内容。</li>
            <li>发票：支付后可在下方「订单与账单」查看订单号；如需发票，请凭订单号后 8 位联系平台运营。</li>
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            <a
              href={accountExportUrl}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink/12 bg-white px-2.5 text-[12px] transition hover:border-teal-500/40"
            >
              <Download size={12} /> 导出我的数据
            </a>
            <button
              onClick={() => setDeleteOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-brick/20 bg-white px-2.5 text-[12px] text-brick transition hover:bg-brick/5"
            >
              <Trash2 size={12} /> 注销账号
            </button>
          </div>
          <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px]">
            <Link to="/terms" className="text-ink-faint transition hover:text-teal-700">用户协议</Link>
            <Link to="/privacy" className="text-ink-faint transition hover:text-teal-700">隐私政策</Link>
            <Link to="/content-policy" className="text-ink-faint transition hover:text-teal-700">内容规范</Link>
            <Link to="/app/compliance" className="text-teal-700 hover:underline">查看合规状态</Link>
          </div>
        </div>
      </section>

      <OrderHistory />

      <ConfirmDialog
        open={revokeOpen}
        title="撤销 API Key？"
        description="撤销后立即进入演示模式，生成结果只用于体验流程；需要重新绑定 Key 才能恢复正式生成。"
        confirmLabel="撤销 Key"
        tone="danger"
        busy={busy}
        onConfirm={() => {
          void revoke().then((ok) => {
            if (ok) setRevokeOpen(false);
          });
        }}
        onClose={() => {
          if (!busy) setRevokeOpen(false);
        }}
      >
        {error ? (
          <p role="alert" className="rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
            {error}
          </p>
        ) : null}
      </ConfirmDialog>

      <UpgradeDialog
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        onUpgraded={refresh}
      />

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="注销账号"
        subtitle="此操作不可恢复"
        width="max-w-md"
      >
        <p className="text-[13px] leading-relaxed text-ink-soft">
          注销会立即删除你的书籍、章节、版本记录、通知与调用记录，并解除 Key 绑定。
          建议先「导出我的数据」保留备份。
        </p>
        <div className="mt-4">
          <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="delete-password">
            输入当前密码确认
          </label>
          <input
            id="delete-password"
            type="password"
            className="field"
            value={deletePassword}
            onChange={(event) => setDeletePassword(event.target.value)}
            autoComplete="current-password"
            placeholder="当前密码"
          />
        </div>
        {deleteError ? (
          <p role="alert" className="mt-3 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
            {deleteError}
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={() => setDeleteOpen(false)}
            className="inline-flex h-9 items-center rounded-lg border border-ink/12 bg-white px-3 text-[12.5px]"
          >
            取消
          </button>
          <button
            onClick={() => void removeAccount()}
            disabled={deleting || deletePassword.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brick px-3 text-[12.5px] font-medium text-white transition hover:bg-brick/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            确认注销
          </button>
        </div>
      </Modal>
    </div>
  );
}
