import { useCallback, useEffect, useState } from 'react';
import { Loader2, ReceiptText, RefreshCw } from 'lucide-react';
import { ApiError, api } from '../../lib/api';
import type { BillingOrder } from '../../lib/types';

const STATUS: Record<string, { label: string; className: string }> = {
  created: { label: '待支付', className: 'border-clay/25 bg-clay/10 text-clay' },
  paid: { label: '已支付', className: 'border-teal-600/25 bg-teal-600/10 text-teal-700' },
  fulfilled: { label: '已生效', className: 'border-moss/25 bg-moss/10 text-moss' },
  cancelled: { label: '已取消', className: 'border-ink/12 bg-paper text-ink-faint' },
  expired: { label: '已过期', className: 'border-ink/12 bg-paper text-ink-faint' },
};

function yuan(cents: number): string {
  return `¥${(cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function OrderHistory() {
  const [orders, setOrders] = useState<BillingOrder[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setOrders(await api.billingOrders());
    } catch (caught) {
      setOrders(null);
      setError(caught instanceof ApiError ? caught.message : '订单加载失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="mt-5 rounded-2xl border border-ink/8 bg-white/70 p-5">
      <div className="flex items-center gap-2">
        <ReceiptText size={15} className="text-teal-700" />
        <h2 className="text-[14px] font-medium">订单与账单</h2>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-label="刷新订单"
          className="ml-auto rounded-lg p-1.5 text-ink-faint transition hover:bg-ink/5 hover:text-ink disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
      <p className="mt-1 text-[11.5px] text-ink-faint">最近 20 笔订单；金额以服务端价目表为准。</p>

      {loading ? (
        <p className="mt-4 flex items-center gap-2 text-[12.5px] text-ink-faint">
          <Loader2 size={13} className="animate-spin" /> 正在加载订单
        </p>
      ) : error ? (
        <p className="mt-4 rounded-lg border border-brick/20 bg-brick/5 px-3 py-2 text-[12px] text-brick">{error}</p>
      ) : (orders ?? []).length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-ink/12 px-3 py-6 text-center text-[12px] text-ink-faint">
          还没有订单。升级方案后，支付记录会显示在这里。
        </p>
      ) : (
        <div className="mt-3 overflow-auto">
          <table className="w-full min-w-[560px] text-left text-[12px]">
            <thead className="text-[10.5px] uppercase tracking-wider text-ink-faint">
              <tr>
                <th className="py-2 font-normal">订单</th>
                <th className="py-2 font-normal">方案</th>
                <th className="py-2 text-right font-normal">金额</th>
                <th className="py-2 text-right font-normal">状态</th>
                <th className="py-2 text-right font-normal">创建时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/6">
              {orders!.map((order) => {
                const status = STATUS[order.status] ?? { label: order.status, className: 'border-ink/12 bg-paper text-ink-faint' };
                return (
                  <tr key={order.id}>
                    <td className="py-2 font-mono text-[11px] text-ink-soft">{order.id.slice(-8)}</td>
                    <td className="py-2">{order.planName} · {order.months} 个月</td>
                    <td className="py-2 text-right tabular-nums">{yuan(order.amountCents)}</td>
                    <td className="py-2 text-right">
                      <span className={`chip ${status.className}`}>{status.label}</span>
                    </td>
                    <td className="py-2 text-right text-ink-faint">
                      {new Date(order.createdAt).toLocaleDateString('zh-CN')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
