/**
 * 方案限额与试用状态：全站唯一口径。
 * 售卖文案（apps/api/src/billing/plans.ts）从这里派生，前端定价页与之对齐。
 * 试用：1 本书、每天 1 章（新章与重生成合计）、每卷 3 章、未导出时每章可重生成 1 次、14 天。
 * 创作者：3 本书、每本每天 4 章、每卷 18 章、修改/重生成不限。
 * 工作室：6 本书、每本每天 6 章、每卷 30 章、修改/重生成不限。
 */
export const TRIAL_DAYS = 14;
export const MS_PER_DAY = 86_400_000;

export type PlanId = 'trial' | 'creator' | 'studio';

export interface PlanLimits {
  label: string;
  books: number;
  /** null 表示不限 */
  chaptersPerDay: number | null;
  /** 建书时允许提交的每卷章数上限 */
  volumeSize: number;
  /** 免费版每章可免费重生成次数；null 表示不限 */
  freeRegeneratePerChapter: number | null;
}

export const PLAN_LIMITS: Record<PlanId, PlanLimits> = {
  trial: { label: '试用', books: 1, chaptersPerDay: 1, volumeSize: 3, freeRegeneratePerChapter: 1 },
  creator: { label: '创作者', books: 3, chaptersPerDay: 4, volumeSize: 18, freeRegeneratePerChapter: null },
  studio: { label: '工作室', books: 6, chaptersPerDay: 6, volumeSize: 30, freeRegeneratePerChapter: null },
};

export interface PlanUser {
  plan?: string | null;
  trial_ends_at?: string | null;
  /** 账号域：customer=普通客户；super=内部超级账号（后台不可见） */
  account_kind?: string | null;
  /** 内部账号：1/true = 绕过所有方案与额度限制（见 scripts/internal-account.mjs） */
  unlimited?: number | boolean | null;
}

/**
 * 内部账号的限额口径：书数用 9999 而不是 null，保持 `PlanLimits.books: number`
 * 的类型不变，前端无需新增 null 分支；每日章数与重生成次数为真正不限。
 */
export const UNLIMITED_LIMITS: PlanLimits = {
  label: '内部',
  books: 9999,
  chaptersPerDay: null,
  volumeSize: 30,
  freeRegeneratePerChapter: null,
};

export function isUnlimited(user: PlanUser | null | undefined): boolean {
  // account_kind='super' 是身份级无限制；unlimited=1 保留给历史/运维开关。
  return Boolean(user && (
    user.account_kind === 'super' || user.unlimited === 1 || user.unlimited === true
  ));
}

export function planOf(plan: string | null | undefined): PlanId {
  if (plan === 'creator' || plan === 'studio') return plan;
  return 'trial';
}

export function limitsFor(plan: string | null | undefined): PlanLimits {
  return PLAN_LIMITS[planOf(plan)];
}

/** 路由统一用这个：内部账号返回无限制口径，普通用户回落到方案限额。 */
export function limitsForUser(user: PlanUser | null | undefined): PlanLimits {
  return isUnlimited(user) ? UNLIMITED_LIMITS : limitsFor(user?.plan);
}

export function trialEndsAtFrom(startIso: string): string {
  const started = new Date(startIso).getTime();
  const base = Number.isFinite(started) ? started : Date.now();
  return new Date(base + TRIAL_DAYS * MS_PER_DAY).toISOString();
}

export interface TrialState {
  endsAt: string | null;
  daysLeft: number | null;
  expired: boolean;
}

/** 只有 trial 方案有到期时间；creator/studio 与内部账号返回 expired=false。 */
export function trialState(user: PlanUser): TrialState {
  if (isUnlimited(user)) return { endsAt: null, daysLeft: null, expired: false };
  if (planOf(user.plan) !== 'trial') return { endsAt: null, daysLeft: null, expired: false };
  const endsAt = user.trial_ends_at ?? null;
  if (!endsAt) return { endsAt: null, daysLeft: null, expired: false };
  const diff = new Date(endsAt).getTime() - Date.now();
  if (!Number.isFinite(diff)) return { endsAt, daysLeft: null, expired: false };
  return {
    endsAt,
    daysLeft: Math.max(0, Math.ceil(diff / MS_PER_DAY)),
    expired: diff <= 0,
  };
}

export function isTrialExpired(user: PlanUser): boolean {
  return trialState(user).expired;
}

export interface PlanBlock {
  error: string;
  message: string;
}

/** 试用到期后统一拦截面：新建书籍、生成章节、重生成、canon 与局部重写。 */
export function trialBlock(user: PlanUser): PlanBlock | null {
  if (isUnlimited(user)) return null;
  if (!isTrialExpired(user)) return null;
  return {
    error: 'trial_expired',
    message: '免费试用已结束。已有书籍仍可阅读、改稿、查看审稿报告与导出；继续生成请升级方案。',
  };
}
