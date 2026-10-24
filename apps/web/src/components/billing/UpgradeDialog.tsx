import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { Check, Clock, Loader2, QrCode, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/format';
import { useAuth } from '../../hooks/useAuth';
import type { BillingOrder, BillingPlan, PaidPlanId } from '../../lib/types';

const POLL_MS = 2000;

function yuan(cents: number): string {
  return `¥${(cents / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
}

function remainingSeconds(expiresAt: string | null): number {
  if (!expiresAt) return 0;
  const deadline = new Date(expiresAt).getTime();
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
}

function countdownText(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * 升级订阅：方案与价格全部来自服务端价目表，前端不做金额计算。
 * 下单后展示微信 Native 二维码并轮询订单状态，成功后刷新当前用户。
 * 本地/测试环境（PAYMENT_MOCK=1）提供模拟支付按钮，生产环境后端返回 404。
 */
export function UpgradeDialog({
  open,
  onClose,
  onUpgraded,
}: {
  open: boolean;
  onClose: () => void;
  onUpgraded?: () => void | Promise<void>;
}) {
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [currentPlan, setCurrentPlan] = useState('trial');
  const [planExpiresAt, setPlanExpiresAt] = useState<string | null>(null);
  const [mock, setMock] = useState(false);
  const [wechatConfigured, setWechatConfigured] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [selectedPlan, setSelectedPlan] = useState<PaidPlanId>('creator');
  const [months, setMonths] = useState(1);
  const [order, setOrder] = useState<BillingOrder | null>(null);
  const [creating, setCreating] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [succeeded, setSucceeded] = useState(false);
  const [pollError, setPollError] = useState('');
  const { user } = useAuth();

  // 同一订单只通知一次，避免轮询触发多次 refresh
  const notifiedRef = useRef(false);
  const pollFailuresRef = useRef(0);
  const upgradedRef = useRef(onUpgraded);
  useEffect(() => {
    upgradedRef.current = onUpgraded;
  }, [onUpgraded]);

  const orderId = order?.id ?? null;
  const orderStatus = order?.status ?? null;
  const orderCodeUrl = order?.codeUrl ?? '';
  const orderExpiresAt = order?.expiresAt ?? null;

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await api.billingPlans();
      setPlans(data.plans);
      setCurrentPlan(data.currentPlan);
      setPlanExpiresAt(data.planExpiresAt);
      setMock(data.mock);
      setWechatConfigured(data.wechatConfigured);
      const first = data.plans[0];
      if (first) {
        setSelectedPlan((prev) => (data.plans.some((item) => item.id === prev) ? prev : first.id));
        setMonths((prev) => (first.periods.some((item) => item.months === prev) ? prev : first.periods[0]?.months ?? 1));
      }
    } catch (caught) {
      setLoadError(caught instanceof ApiError ? caught.message : '加载价目表失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setOrder(null);
    setError('');
    setSucceeded(false);
    setQrDataUrl('');
    notifiedRef.current = false;
    void loadPlans();
  }, [open, loadPlans]);

  const plan = useMemo(() => plans.find((item) => item.id === selectedPlan) ?? null, [plans, selectedPlan]);
  const period = useMemo(
    () => plan?.periods.find((item) => item.months === months) ?? plan?.periods[0] ?? null,
    [plan, months],
  );

  // 订单状态轮询：created/paid 都继续查，直到 fulfilled 或过期/取消
  useEffect(() => {
    if (!orderId || !orderStatus || !open) return;
    if (orderStatus === 'fulfilled' || orderStatus === 'paid') return;
    if (orderStatus === 'cancelled' || orderStatus === 'expired') return;

    let disposed = false;
    setPollError('');
    pollFailuresRef.current = 0;
    const timer = setInterval(async () => {
      try {
        const next = await api.billingOrder(orderId);
        if (disposed) return;
        pollFailuresRef.current = 0;
        setPollError('');
        setOrder(next);
        if (next.status === 'fulfilled' || next.status === 'paid') {
          if (notifiedRef.current) return;
          notifiedRef.current = true;
          setSucceeded(true);
          await upgradedRef.current?.();
        }
      } catch {
        if (disposed) return;
        pollFailuresRef.current += 1;
        if (pollFailuresRef.current >= 3) {
          setPollError('暂时无法确认支付结果。若已扣款，请勿重复支付，可稍后重新查询或查看订单历史。');
        }
      }
    }, POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [orderId, orderStatus, open]);

  // 二维码倒计时
  useEffect(() => {
    if (orderStatus !== 'created' || !orderExpiresAt) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => setSecondsLeft(remainingSeconds(orderExpiresAt));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [orderStatus, orderExpiresAt]);

  // 微信 Native 链接转二维码；mock 订单不生成
  useEffect(() => {
    if (!orderCodeUrl || orderCodeUrl.startsWith('mock://')) {
      setQrDataUrl('');
      return;
    }
    let disposed = false;
    QRCode.toDataURL(orderCodeUrl, { width: 224, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (!disposed) setQrDataUrl(url);
      })
      .catch(() => {
        if (!disposed) setError('二维码生成失败，请刷新后重试');
      });
    return () => {
      disposed = true;
    };
  }, [order]);

  const createOrder = async () => {
    if (!period) return;
    setCreating(true);
    setError('');
    setSucceeded(false);
    notifiedRef.current = false;
    try {
      const result = await api.createBillingOrder(selectedPlan, period.months);
      setOrder(result.order);
      setSecondsLeft(remainingSeconds(result.order.expiresAt));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '下单失败，请稍后重试');
    } finally {
      setCreating(false);
    }
  };

  const refreshOrder = async () => {
    if (!order) return;
    setPaying(true);
    setError('');
    try {
      const next = await api.billingOrder(order.id);
      setOrder(next);
      setPollError('');
      pollFailuresRef.current = 0;
      if (next.status === 'fulfilled' || next.status === 'paid') {
        if (!notifiedRef.current) {
          notifiedRef.current = true;
          setSucceeded(true);
          await onUpgraded?.();
        }
      }
    } catch (caught) {
      setPollError(caught instanceof ApiError ? caught.message : '仍然无法确认支付结果，请稍后再试');
    } finally {
      setPaying(false);
    }
  };

  const mockPay = async () => {
    if (!order) return;
    setPaying(true);
    setError('');
    try {
      await api.mockPayOrder(order.id);
      setOrder((prev) => (prev ? { ...prev, status: 'fulfilled', paidAt: new Date().toISOString() } : prev));
      setSucceeded(true);
      if (!notifiedRef.current) {
        notifiedRef.current = true;
        await onUpgraded?.();
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '模拟支付失败');
    } finally {
      setPaying(false);
    }
  };

  const closeAndReset = () => {
    setOrder(null);
    setError('');
    setPollError('');
    setSucceeded(false);
    setQrDataUrl('');
    onClose();
  };

  const canBuy = wechatConfigured || mock;

  return (
    <Modal
      open={open}
      onClose={closeAndReset}
      title={succeeded ? '升级成功' : '升级方案'}
      subtitle={succeeded ? '新额度已立即生效' : '按需购买，到期后自动降级为试用'}
      width="max-w-3xl"
    >
      {succeeded ? (
        <div className="py-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-moss/10 text-moss">
            <Check size={22} />
          </div>
          <p className="mt-4 text-[14px] font-medium">支付完成，方案已升级</p>
          <p className="mt-1 text-[12.5px] text-ink-soft">
            书籍数量与每日章节额度已即时生效；
            {user?.emailVerified ? '收据邮件会发送到已验证邮箱。' : '邮箱尚未验证，收据可能无法送达，请尽快在设置中完成验证。'}
          </p>
          <button
            onClick={closeAndReset}
            className="mt-6 inline-flex h-10 items-center rounded-xl bg-teal-600 px-5 text-[13px] font-medium text-white hover:bg-teal-500"
          >
            开始创作
          </button>
        </div>
      ) : loading ? (
        <div className="flex items-center gap-2 py-10 text-[13px] text-ink-soft">
          <Loader2 size={14} className="animate-spin" /> 正在加载价目表…
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-brick/20 bg-brick/5 px-4 py-3 text-[12.5px] text-brick">
          {loadError}
          <button onClick={() => void loadPlans()} className="ml-2 underline">
            重试
          </button>
        </div>
      ) : order ? (
        <div className="grid gap-6 sm:grid-cols-[220px_1fr]">
          <div className="flex flex-col items-center rounded-xl border border-ink/8 bg-paper/60 p-4">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="微信支付二维码" className="h-52 w-52" />
            ) : (
              <div className="flex h-52 w-52 flex-col items-center justify-center gap-2 text-ink-faint">
                <QrCode size={36} />
                <span className="text-[12px]">{mock ? '模拟支付模式' : '二维码生成中…'}</span>
              </div>
            )}
            <p className="mt-3 flex items-center gap-1 text-[12px] text-ink-soft">
              <Clock size={12} />
              {order.status === 'created'
                ? secondsLeft > 0
                  ? `剩余 ${countdownText(secondsLeft)}`
                  : '二维码已过期'
                : order.status === 'cancelled'
                  ? '订单已取消'
                  : order.status === 'expired'
                    ? '订单已过期'
                    : '等待支付结果…'}
            </p>
          </div>

          <div>
            <div className="flex items-baseline justify-between">
              <div>
                <p className="text-[15px] font-medium">{order.planName}方案 · {order.months} 个月</p>
                <p className="mt-1 text-[12.5px] text-ink-soft">订单号 {order.id}</p>
              </div>
              <p className="font-serif text-[24px]">{yuan(order.amountCents)}</p>
            </div>

            <ul className="mt-4 space-y-2 text-[12.5px] text-ink-soft">
              <li className="flex gap-2"><ShieldCheck size={14} className="mt-0.5 shrink-0 text-teal-700" /> 支付回调幂等，重复通知不会重复加时长。</li>
              <li className="flex gap-2"><Clock size={14} className="mt-0.5 shrink-0 text-teal-700" /> 从当前到期时间顺延，未到期部分不浪费。</li>
              <li className="flex gap-2"><RefreshCw size={14} className="mt-0.5 shrink-0 text-teal-700" /> 二维码过期可重新下单，旧订单会自动取消。</li>
            </ul>

            {!user?.emailVerified ? (
              <div className="mt-4 rounded-lg border border-clay/25 bg-clay/[0.06] px-3 py-2 text-[11.5px] leading-relaxed text-clay">
                邮箱尚未验证，支付收据可能无法送达。
                <Link to="/app/settings" onClick={closeAndReset} className="ml-1 underline">去设置验证</Link>
              </div>
            ) : null}

            {pollError ? (
              <div className="mt-4 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[11.5px] leading-relaxed text-brick">
                {pollError}
                <button onClick={() => void refreshOrder()} disabled={paying} className="ml-2 underline disabled:opacity-50">
                  重新查询
                </button>
              </div>
            ) : null}

            {mock ? (
              <button
                onClick={() => void mockPay()}
                disabled={paying || order.status !== 'created'}
                className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {paying ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                模拟支付成功（仅本地）
              </button>
            ) : (
              <p className="mt-5 text-[12.5px] leading-relaxed text-ink-soft">
                请使用微信扫描左侧二维码完成支付。支付成功后本页会自动刷新；如关闭弹窗，可在设置 → 订单与账单查看结果。
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                onClick={() => void createOrder()}
                disabled={creating}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink/12 bg-white px-3 text-[12.5px] transition hover:border-teal-500/40 disabled:opacity-50"
              >
                {creating ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                重新下单
              </button>
              <button
                onClick={() => { setOrder(null); setError(''); }}
                className="inline-flex h-9 items-center rounded-lg border border-ink/12 bg-white px-3 text-[12.5px] transition hover:border-teal-500/40"
              >
                更换方案
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] text-ink-soft">
              当前方案：<span className="text-ink">{plans.find((item) => item.id === currentPlan)?.name ?? (currentPlan === 'trial' ? '试用版' : currentPlan)}</span>
              {planExpiresAt ? <span className="text-ink-faint">（到期 {planExpiresAt.slice(0, 10)}）</span> : null}
            </p>
            {planExpiresAt ? (
              <p className="text-[11.5px] text-ink-faint">续费将从当前到期时间顺延</p>
            ) : null}
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {plans.map((item) => {
              const active = item.id === selectedPlan;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setSelectedPlan(item.id);
                    setMonths((prev) => (item.periods.some((p) => p.months === prev) ? prev : item.periods[0]?.months ?? 1));
                  }}
                  className={cn(
                    'rounded-xl border p-4 text-left transition',
                    active
                      ? 'border-teal-600/50 bg-teal-600/[0.05] shadow-sm'
                      : 'border-ink/8 bg-white/70 hover:border-teal-500/30',
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] font-medium">{item.name}</span>
                    <span className="text-[12.5px] text-ink-soft">{yuan(item.monthlyCents)}/月</span>
                  </div>
                  <p className="mt-1 text-[12px] text-ink-faint">{item.tagline}</p>
                  <ul className="mt-3 space-y-1 text-[12px] text-ink-soft">
                    {item.features.map((feature) => (
                      <li key={feature} className="flex gap-1.5">
                        <Check size={12} className="mt-0.5 shrink-0 text-teal-700" /> {feature}
                      </li>
                    ))}
                  </ul>
                </button>
              );
            })}
          </div>

          {plan ? (
            <div className="mt-5">
              <p className="label">购买时长</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {plan.periods.map((item) => (
                  <button
                    key={item.months}
                    onClick={() => setMonths(item.months)}
                    className={cn(
                      'rounded-lg border px-3 py-2 text-[12.5px] transition',
                      item.months === months
                        ? 'border-teal-600/50 bg-teal-600/[0.06] text-teal-700'
                        : 'border-ink/12 bg-white hover:border-teal-500/30',
                    )}
                  >
                    <span className="font-medium">{item.label}</span>
                    <span className="ml-2 text-ink-soft">{yuan(item.amountCents)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {!canBuy ? (
            <div className="mt-5 flex items-start gap-2 rounded-xl border border-clay/25 bg-clay/[0.06] px-4 py-3 text-[12.5px] text-ink-soft">
              <TriangleAlert size={15} className="mt-0.5 shrink-0 text-clay" />
              在线支付暂未开通。可联系管理员手动开通方案，开通后立即生效。
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="mt-4 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">
              {error}
            </p>
          ) : null}

          <div className="mt-5 flex items-center justify-between gap-3">
            <p className="text-[11.5px] leading-relaxed text-ink-faint">
              支付由微信支付提供，平台不存储银行卡信息。购买即表示同意服务条款与退款政策。
            </p>
            <button
              onClick={() => void createOrder()}
              disabled={!canBuy || creating || !period}
              title={!canBuy ? '在线支付未配置，请联系管理员手动开通' : !period ? '请选择购买时长' : undefined}
              className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl bg-teal-600 px-5 text-[13px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {creating ? <Loader2 size={14} className="animate-spin" /> : null}
              {period ? `${yuan(period.amountCents)} 立即升级` : '立即升级'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
