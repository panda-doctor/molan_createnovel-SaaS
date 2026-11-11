/**
 * 后台用户管理：列表 / 详情 / 改方案与状态。
 *
 * 三条硬口径：
 *   1. 手机号是 PII：只有 user:read:pii 才在响应里出现。没权限时**整个字段省略**——
 *      返回 null 等于把"这个账号有没有绑手机号"也一并告诉了对方。
 *   2. 方案限额的唯一事实源是 plans.ts#PLAN_LIMITS：这里只改 users.plan，
 *      绝不写任何配额数字；限额由 plans.ts 按 plan 派生。
 *   3. 改方案 / 改状态必须与 recordAudit 同事务——业务改了但没留痕等于没做。
 *      审计的 before/after 只记被改的那个字段，不把整行用户数据抄进日志。
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { can } from '../../admin/permissions';
import { requireAdmin, requirePermission } from '../../admin/session';
import { exec, many, one, transaction, uid } from '../../db';
import { asyncHandler } from '../../http';
import { PLAN_LIMITS, type PlanId } from '../../plans';
import { dayKey, quotaFor } from '../../quotas';

export const adminUsersRouter = Router();

// 整棵子树先要求管理员会话；具体权限码在每条路由上单独声明（两层缺一不可）
adminUsersRouter.use(requireAdmin);

const USER_STATUSES = ['active', 'disabled'] as const;

/** 方案 id 从 PLAN_LIMITS 的键派生：新增方案只改 plans.ts，这里自动跟上。 */
function isPlanId(value: string): value is PlanId {
  return Object.hasOwn(PLAN_LIMITS, value);
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  plan: string;
  status: string;
  phone: string | null;
  trial_ends_at: string | null;
  plan_expires_at: string | null;
  created_at: string;
  books: number;
  chapters: number;
  words: number;
}

interface OrderRow {
  id: string;
  plan: string;
  amount_cents: number;
  status: string;
  created_at: string;
}

interface BookRow {
  id: string;
  title: string;
  status: string;
  total_chapters: number;
  volume_size: number;
}

interface UserSummary {
  id: string;
  email: string;
  name: string;
  plan: string;
  status: string;
  trialEndsAt: string | null;
  planExpiresAt: string | null;
  createdAt: string;
  books: number;
  chapters: number;
  words: number;
  /** 仅 user:read:pii 持有者可见；无权限时该键**不存在** */
  phone?: string | null;
}

function toSummary(row: UserRow, withPhone: boolean): UserSummary {
  const summary: UserSummary = {
    id: row.id,
    email: row.email,
    name: row.name,
    plan: row.plan,
    status: row.status,
    trialEndsAt: row.trial_ends_at,
    planExpiresAt: row.plan_expires_at,
    createdAt: row.created_at,
    books: row.books,
    chapters: row.chapters,
    words: row.words,
  };
  if (withPhone) summary.phone = row.phone;
  return summary;
}

/**
 * 统计口径：books / chapters 只数当前还存在的记录，words 取章节已保存的 word_count 之和。
 * 用相关子查询而不是三张表 LEFT JOIN + GROUP BY，避免聚合行数互相放大（也省掉 DISTINCT）。
 */
const USER_SELECT = `
  SELECT u.id, u.email, u.name, u.plan, u.status, u.phone, u.trial_ends_at, u.plan_expires_at, u.created_at,
    (SELECT COUNT(*) FROM books b WHERE b.user_id = u.id) AS books,
    (SELECT COUNT(*) FROM chapters c JOIN books b ON b.id = c.book_id WHERE b.user_id = u.id) AS chapters,
    (SELECT COALESCE(SUM(c.word_count), 0) FROM chapters c JOIN books b ON b.id = c.book_id WHERE b.user_id = u.id) AS words
  FROM users u
`;

const SORT_SQL = {
  createdAt: 'u.created_at DESC, u.id DESC',
  words: 'words DESC, u.created_at DESC',
  chapters: 'chapters DESC, u.created_at DESC',
} as const;

const listQuerySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  plan: z.string().refine(isPlanId, 'plan 只能是 trial / creator / studio').optional(),
  status: z.enum(USER_STATUSES, { errorMap: () => ({ message: 'status 只能是 active / disabled' }) }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  // 上限 100 在下面夹紧而不是直接 400：翻页参数越界时给前端一页数据比整页报错更有用
  pageSize: z.coerce.number().int().min(1).default(20),
  sort: z.enum(['createdAt', 'words', 'chapters']).default('createdAt'),
});

const patchSchema = z.object({
  plan: z.string().refine(isPlanId, 'plan 只能是 trial / creator / studio').optional(),
  status: z.enum(USER_STATUSES, { errorMap: () => ({ message: 'status 只能是 active / disabled' }) }).optional(),
  reason: z.string({ required_error: '请填写变更理由（2–200 字）' }).trim()
    .min(2, '变更理由至少 2 个字').max(200, '变更理由最多 200 个字'),
}).strict('只接受 plan / status / reason 三个字段').refine(
  (body) => body.plan !== undefined || body.status !== undefined,
  { message: 'plan 与 status 至少修改一项' },
);

const quotaGrantSchema = z.object({
  bookId: z.string().trim().min(1, '请选择书籍').max(80),
  chapters: z.coerce.number().int().min(1, '至少补 1 章').max(100, '单次最多补 100 章'),
  reason: z.string({ required_error: '请填写补额度理由（2–200 字）' }).trim()
    .min(2, '理由至少 2 个字').max(200, '理由最多 200 个字'),
}).strict('只接受 bookId / chapters / reason 三个字段');

/** 只取单值字符串参数：重复参数与空串一律忽略，交给 schema 用默认值。 */
function queryStrings(query: Request['query']): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

/** LIKE 通配转义：用户输入的 % 与 _ 按字面匹配，否则 q=% 等于不加筛选。 */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

adminUsersRouter.get('/', requirePermission('user:read'), (req, res) => {
  const admin = req.admin!;
  const parsed = listQuerySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const { q, plan, status, page, sort } = parsed.data;
  const pageSize = Math.min(parsed.data.pageSize, 100);

  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    const pattern = likePattern(q);
    // 手机号是否参与搜索，取决于调用者有没有 PII 权限。
    // 不加这条限制，财务等角色虽然看不到 phone 字段，仍可用"精确手机号"
    // 试探出某个号码是否属于本站账号——字段省略了，筛选侧照旧泄露。
    if (can(req.admin!.role, 'user:read:pii')) {
      where.push("(u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.phone LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern);
    } else {
      where.push("(u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }
  }
  if (plan) {
    where.push('u.plan = ?');
    params.push(plan);
  }
  if (status) {
    where.push('u.status = ?');
    params.push(status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const total = one<{ n: number }>(`SELECT COUNT(*) AS n FROM users u ${whereSql}`, ...params)?.n ?? 0;
  const rows = many<UserRow>(
    `${USER_SELECT} ${whereSql} ORDER BY ${SORT_SQL[sort]} LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({
    items: rows.map((row) => toSummary(row, can(admin.role, 'user:read:pii'))),
    total,
    page,
    pageSize,
  });
});

adminUsersRouter.get('/:id', requirePermission('user:read'), (req, res) => {
  const admin = req.admin!;
  const row = one<UserRow>(`${USER_SELECT} WHERE u.id = ?`, req.params.id);
  if (!row) {
    res.status(404).json({ error: 'not_found', message: '用户不存在' });
    return;
  }

  // 最近 5 笔订单：只给账务字段，不返回支付凭据 / 回调报文。
  // 本接口**绝不返回任何章节正文**——后台只做运营，不需要也不应该拿到作者稿件。
  const orders = many<OrderRow>(
    'SELECT id, plan, amount_cents, status, created_at FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 5',
    row.id,
  );

  // 书籍 + 今日额度：后台补额度需要知道是哪本书，PLAN_LIMITS 仍是基础口径。
  const books = many<BookRow>(
    'SELECT id, title, status, total_chapters, volume_size FROM books WHERE user_id = ? ORDER BY created_at DESC',
    row.id,
  );

  res.json({
    ...toSummary(row, can(admin.role, 'user:read:pii')),
    orders: orders.map((order) => ({
      id: order.id,
      plan: order.plan,
      amountCents: order.amount_cents,
      status: order.status,
      createdAt: order.created_at,
    })),
    bookList: books.map((book) => ({
      id: book.id,
      title: book.title,
      status: book.status,
      totalChapters: book.total_chapters,
      volumeSize: book.volume_size,
      quota: quotaFor(row.id, book.id, row.plan),
    })),
  });
});

adminUsersRouter.post('/:id/quota-grants', requirePermission('user:write'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = quotaGrantSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const target = one<{ id: string; plan: string }>('SELECT id, plan FROM users WHERE id = ?', req.params.id);
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '用户不存在' });
    return;
  }

  const book = one<{ id: string; title: string }>(
    'SELECT id, title FROM books WHERE id = ? AND user_id = ?', parsed.data.bookId, target.id,
  );
  if (!book) {
    res.status(404).json({ error: 'book_not_found', message: '书籍不存在或不属于该用户' });
    return;
  }

  const day = dayKey();
  const beforeQuota = quotaFor(target.id, book.id, target.plan);
  const grantId = uid();
  const meta = clientMeta(req);

  transaction(() => {
    exec(
      `INSERT INTO quota_grants (id, user_id, book_id, day, chapters, reason, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      grantId, target.id, book.id, day, parsed.data.chapters, parsed.data.reason, admin.email, new Date().toISOString(),
    );
    recordAudit({
      admin,
      action: 'user.quota.grant',
      targetType: 'user',
      targetId: target.id,
      before: { bookId: book.id, quota: beforeQuota },
      after: { bookId: book.id, day, chapters: parsed.data.chapters },
      reason: parsed.data.reason,
      ...meta,
    });
  });

  res.json({
    ok: true,
    grantId,
    bookId: book.id,
    day,
    chapters: parsed.data.chapters,
    quota: quotaFor(target.id, book.id, target.plan),
  });
}));

adminUsersRouter.patch('/:id', requirePermission('user:write'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const { plan, status, reason } = parsed.data;

  const target = one<{ id: string; plan: string; status: string }>(
    'SELECT id, plan, status FROM users WHERE id = ?', req.params.id,
  );
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '用户不存在' });
    return;
  }

  const planChanged = plan !== undefined && plan !== target.plan;
  const statusChanged = status !== undefined && status !== target.status;
  const nextPlan = plan ?? target.plan;
  const nextStatus = status ?? target.status;

  // 幂等：提交与现状相同的值不写审计，避免日志里出现"改了但没改"的噪声
  if (!planChanged && !statusChanged) {
    res.json({ ok: true, id: target.id, plan: nextPlan, status: nextStatus });
    return;
  }

  const meta = clientMeta(req);
  transaction(() => {
    // 业务写入与审计同事务：审计写失败会一起回滚，不会出现"改了但没留痕"
    if (planChanged) {
      exec('UPDATE users SET plan = ? WHERE id = ?', nextPlan, target.id);
      recordAudit({
        admin, action: 'user.plan.change', targetType: 'user', targetId: target.id,
        before: { plan: target.plan }, after: { plan: nextPlan }, reason, ...meta,
      });
    }
    if (statusChanged) {
      // 停用与恢复都自增纪元：停用立即踢下线，恢复后旧 Cookie 也不会复活
      exec('UPDATE users SET status = ?, session_epoch = session_epoch + 1 WHERE id = ?', nextStatus, target.id);
      recordAudit({
        admin, action: 'user.status.change', targetType: 'user', targetId: target.id,
        before: { status: target.status }, after: { status: nextStatus }, reason, ...meta,
      });
    }
  });

  res.json({ ok: true, id: target.id, plan: nextPlan, status: nextStatus });
}));