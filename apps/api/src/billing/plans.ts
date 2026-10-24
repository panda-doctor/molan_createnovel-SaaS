/**
 * 价目表：金额一律以“分”为单位，服务端是唯一事实源。
 * 前端只展示 quote 接口返回的价格，不参与计算，防止篡改金额。
 */

export type PaidPlan = 'creator' | 'studio';

export interface PlanPeriod {
  months: number;
  amountCents: number;
  label: string;
}

export interface PlanDefinition {
  id: PaidPlan;
  name: string;
  tagline: string;
  monthlyCents: number;
  features: string[];
  periods: PlanPeriod[];
}

export const PAID_PLANS: PlanDefinition[] = [
  {
    id: 'creator',
    name: '创作者',
    tagline: '稳定日更，按书管理额度',
    monthlyCents: 3900,
    features: ['最多 3 本书', '每本书每天 6 章', '每卷最多 30 章', '不限次修改与重生成', 'TXT / DOCX 导出'],
    periods: [
      { months: 1, amountCents: 3900, label: '1 个月' },
      { months: 3, amountCents: 10500, label: '3 个月 · 省 12 元' },
      { months: 12, amountCents: 35800, label: '12 个月 · 省 110 元' },
    ],
  },
  {
    id: 'studio',
    name: '工作室',
    tagline: '多书并行与更高额度',
    monthlyCents: 19900,
    features: ['最多 20 本书', '每本书每天 20 章', '每卷最多 30 章', '优先队列与批量导出', '专属支持'],
    periods: [
      { months: 1, amountCents: 19900, label: '1 个月' },
      { months: 3, amountCents: 53700, label: '3 个月 · 省 600 元' },
      { months: 12, amountCents: 179000, label: '12 个月 · 省 5988 元' },
    ],
  },
];

export function quote(planId: string, months: number): { plan: PlanDefinition; period: PlanPeriod } | null {
  const plan = PAID_PLANS.find((item) => item.id === planId);
  if (!plan) return null;
  const period = plan.periods.find((item) => item.months === months);
  if (!period) return null;
  return { plan, period };
}

export function planNameOf(planId: string): string {
  return PAID_PLANS.find((item) => item.id === planId)?.name ?? planId;
}

/** 从当前到期时间起顺延；已过期则从现在起算。 */
export function extendExpiry(currentIso: string | null, months: number, nowMs: number = Date.now()): string {
  const current = currentIso ? new Date(currentIso).getTime() : 0;
  const base = Number.isFinite(current) && current > nowMs ? current : nowMs;
  const next = new Date(base);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next.toISOString();
}
