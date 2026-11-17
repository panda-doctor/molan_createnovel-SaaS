/**
 * 后台数据看板：只做聚合，不返回用户/章节正文。
 *
 * 收入与金额只对 `billing:read` 返回；其余角色只看数量类指标。
 */
import { Router } from 'express';
import { z } from 'zod';
import { can } from '../../admin/permissions';
import { requireAdmin, requirePermission } from '../../admin/session';
import { many, one } from '../../db';

export const adminDashboardRouter = Router();

adminDashboardRouter.use(requireAdmin);

const querySchema = z.object({
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
});

function normalizeFrom(value?: string): string {
  if (!value) return new Date(Date.now() - 29 * 86_400_000).toISOString();
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value;
}

function normalizeTo(value?: string): string {
  if (!value) return new Date().toISOString();
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value;
}

function dayKeys(from: string, to: string): string[] {
  const keys: string[] = [];
  const start = new Date(`${from.slice(0, 10)}T00:00:00.000Z`).getTime();
  const end = new Date(`${to.slice(0, 10)}T00:00:00.000Z`).getTime();
  for (let time = start; time <= end && keys.length < 365; time += 86_400_000) {
    keys.push(new Date(time).toISOString().slice(0, 10));
  }
  return keys;
}

function count(sql: string, ...params: unknown[]): number {
  return one<{ n: number }>(sql, ...params)?.n ?? 0;
}

adminDashboardRouter.get('/', requirePermission('dashboard:view'), (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const from = normalizeFrom(parsed.data.from);
  const to = normalizeTo(parsed.data.to);
  if (new Date(from).getTime() > new Date(to).getTime()) {
    res.status(400).json({ error: 'invalid_range', message: '开始时间不能晚于结束时间' });
    return;
  }
  const withRevenue = can(req.admin!.role, 'billing:read');

  const usersTotal = count('SELECT COUNT(*) AS n FROM customer_users');
  const newUsers = count('SELECT COUNT(*) AS n FROM customer_users WHERE created_at >= ? AND created_at <= ?', from, to);
  const booksTotal = count('SELECT COUNT(*) AS n FROM books');
  const chaptersTotal = count('SELECT COUNT(*) AS n FROM chapters');
  const wordsTotal = one<{ n: number | null }>('SELECT SUM(word_count) AS n FROM chapters')?.n ?? 0;
  const needsReview = count("SELECT COUNT(*) AS n FROM chapters WHERE status = 'needs_review'");
  const ordersTotal = count('SELECT COUNT(*) AS n FROM orders WHERE created_at >= ? AND created_at <= ?', from, to);
  const paidOrders = count(
    "SELECT COUNT(*) AS n FROM orders WHERE status IN ('paid','fulfilled') AND paid_at >= ? AND paid_at <= ?",
    from, to,
  );
  const jobsQueued = count("SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued'");
  const jobsRunning = count("SELECT COUNT(*) AS n FROM jobs WHERE status = 'running'");
  const jobsFailed = count("SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed'");
  const moderationBlocks = count(
    "SELECT COUNT(*) AS n FROM moderation_logs WHERE decision = 'block' AND created_at >= ? AND created_at <= ?",
    from, to,
  );
  const feedbackOpen = count("SELECT COUNT(*) AS n FROM feedback WHERE status = 'open'");
  const leadsNew = count("SELECT COUNT(*) AS n FROM leads WHERE status = 'new'");

  const userSeries = many<{ day: string; n: number }>(
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n
       FROM customer_users WHERE created_at >= ? AND created_at <= ?
      GROUP BY day`,
    from, to,
  );
  const chapterSeries = many<{ day: string; n: number }>(
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n
       FROM chapters WHERE created_at >= ? AND created_at <= ?
      GROUP BY day`,
    from, to,
  );
  const revenueSeries = withRevenue
    ? many<{ day: string; n: number; amount: number | null }>(
      `SELECT substr(paid_at, 1, 10) AS day, COUNT(*) AS n, SUM(amount_cents) AS amount
         FROM orders
        WHERE status IN ('paid','fulfilled') AND paid_at >= ? AND paid_at <= ?
        GROUP BY day`,
      from, to,
    )
    : [];

  const usersByDay = new Map(userSeries.map((row) => [row.day, row.n]));
  const chaptersByDay = new Map(chapterSeries.map((row) => [row.day, row.n]));
  const revenueByDay = new Map(revenueSeries.map((row) => [row.day, { orders: row.n, amountCents: row.amount ?? 0 }]));

  const series = dayKeys(from, to).map((date) => ({
    date,
    newUsers: usersByDay.get(date) ?? 0,
    chapters: chaptersByDay.get(date) ?? 0,
    ...(withRevenue
      ? {
          paidOrders: revenueByDay.get(date)?.orders ?? 0,
          revenueCents: revenueByDay.get(date)?.amountCents ?? 0,
        }
      : {}),
  }));

  res.json({
    range: { from, to, days: series.length },
    totals: {
      users: usersTotal,
      newUsers,
      books: booksTotal,
      chapters: chaptersTotal,
      words: wordsTotal,
      needsReview,
      orders: ordersTotal,
      paidOrders,
      jobsQueued,
      jobsRunning,
      jobsFailed,
      moderationBlocks,
      feedbackOpen,
      leadsNew,
      ...(withRevenue
        ? { revenueCents: count("SELECT COALESCE(SUM(amount_cents), 0) AS n FROM orders WHERE status IN ('paid','fulfilled') AND paid_at >= ? AND paid_at <= ?", from, to) }
        : {}),
    },
    series,
  });
});