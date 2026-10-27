/**
 * 价目表：金额一律以“分”为单位，服务端是唯一事实源。
 * 前端只展示 quote 接口返回的价格，不参与计算，防止篡改金额。
 *
 * 权益文案同样只有这一个事实源：档位数字由 PLAN_LIMITS 派生，不再手写。
 * 历史上这里写过「20 本书 / 每本书每天 20 章 / 专属支持」，既与执法口径（99 本 / 不限）
 * 不一致，也包含根本不存在的功能 —— 现改为派生，改 plans.ts 即自动跟随。
 */
import { PLAN_LIMITS } from '../plans';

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

/** 三条额度文案直接由限额口径生成。 */
function quotaFeatures(plan: PaidPlan): string[] {
  const limits = PLAN_LIMITS[plan];
  return [
    `最多 ${limits.books} 本书`,
    limits.chaptersPerDay == null ? '每本书每天不限章数' : `每本书每天 ${limits.chaptersPerDay} 章`,
    `每卷最多 ${limits.volumeSize} 章`,
  ];
}

export const PAID_PLANS: PlanDefinition[] = [
  {
    id: 'creator',
    name: '创作者',
    tagline: '稳定日更，按书管理额度',
    monthlyCents: 3900,
    features: [...quotaFeatures('creator'), '不限次修改与重生成', '版本历史与选区重写', 'TXT / DOCX 导出'],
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
    features: [
      ...quotaFeatures('studio'),
      // 2026-10-27 已实现：全局并发上限 + 按方案优先的任务调度；批量导出成 zip（本批 ≤10 本、合计 ≤300 万字）
      '优先队列（工作室任务优先派发）',
      '批量导出（多本一次打包 zip）',
      '不限次修改与重生成',
      'TXT / DOCX 导出',
    ],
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
