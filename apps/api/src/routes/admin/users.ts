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
import { exec, many, now, one, transaction, uid } from '../../db';
import { asyncHandler } from '../../http';
import { hashPassword } from '../../crypto';
import { PLAN_LIMITS, trialEndsAtFrom, type PlanId } from '../../plans';
import { dayKey, quotaFor } from '../../quotas';

export const adminUsersRouter = Router();

// 整棵子树先要求管理员会话；具体权限码在每条路由上单独声明（两层缺一不可）
adminUsersRouter.use(requireAdmin);

const USER_STATUSES = ['active', 'disabled'] as const;

/** 手机号只做规范化与格式校验，与 C 端注册保持一致。 */
const phoneSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, '').replace(/^\+?86/, ''))
  .refine((value) => /^1[3-9]\d{9}$/.test(value), '请输入 11 位手机号');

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
  unlimited: number;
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
  /** 内部无限制账号（只读展示，后台不可修改） */
  unlimited: boolean;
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
    unlimited: Boolean(row.unlimited),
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
 * 只读 customer_users 视图：account_kind='super' 的内部超级账号永远不会出现在后台用户管理。
 */
const USER_SELECT = `
  SELECT u.id, u.email, u.name, u.plan, u.status, u.phone, u.trial_ends_at, u.plan_expires_at, u.unlimited, u.created_at,
    (SELECT COUNT(*) FROM books b WHERE b.user_id = u.id) AS books,
    (SELECT COUNT(*) FROM chapters c JOIN books b ON b.id = c.book_id WHERE b.user_id = u.id) AS chapters,
    (SELECT COALESCE(SUM(c.word_count), 0) FROM chapters c JOIN books b ON b.id = c.book_id WHERE b.user_id = u.id) AS words
  FROM customer_users u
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

const reasonSchema = z.string({ required_error: '请填写变更理由（2–200 字）' }).trim()
  .min(2, '变更理由至少 2 个字').max(200, '变更理由最多 200 个字');

const createSchema = z.object({
  email: z.string().trim().toLowerCase().email('邮箱格式不正确').max(160, '邮箱过长'),
  name: z.string().trim().min(1, '请填写姓名').max(24, '姓名最多 24 个字'),
  phone: phoneSchema.nullable().optional(),
  password: z.string().min(8, '密码至少 8 位').max(200, '密码最多 200 位'),
  plan: z.string().refine(isPlanId, 'plan 只能是 trial / creator / studio').default('trial'),
  status: z.enum(USER_STATUSES, { errorMap: () => ({ message: 'status 只能是 active / disabled' }) }).default('active'),
  reason: reasonSchema,
}).strict('只接受 email / name / phone / password / plan / status / reason 字段');

const patchSchema = z.object({
  name: z.string().trim().min(1, '姓名不能为空').max(24, '姓名最多 24 个字').optional(),
  phone: phoneSchema.nullable().optional(),
  plan: z.string().refine(isPlanId, 'plan 只能是 trial / creator / studio').optional(),
  status: z.enum(USER_STATUSES, { errorMap: () => ({ message: 'status 只能是 active / disabled' }) }).optional(),
  reason: reasonSchema,
}).strict('只接受 name / phone / plan / status / reason 字段').refine(
  (body) => body.name !== undefined || body.phone !== undefined
    || body.plan !== undefined || body.status !== undefined,
  { message: 'name、phone、plan、status 至少修改一项' },
);

const deleteSchema = z.object({
  confirmEmail: z.string().trim().toLowerCase().email('确认邮箱格式不正确'),
  reason: reasonSchema,
}).strict('只接受 confirmEmail / reason 两个字段');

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

/** 审计里不保留完整手机号，只留后四位便于核对。 */
function maskPhone(phone: string | null): string | null {
  return phone ? `***${phone.slice(-4)}` : null;
}

adminUsersRouter.post('/', requirePermission('user:write'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { email, name, password, plan, status, reason } = parsed.data;
  const phone = parsed.data.phone ?? null;
  if (phone && !can(admin.role, 'user:read:pii')) {
    res.status(403).json({ error: 'forbidden', message: '当前角色不能写入手机号' });
    return;
  }

  if (one<{ id: string }>('SELECT id FROM users WHERE email = ?', email)) {
    res.status(409).json({ error: 'email_taken', message: '该邮箱已注册' });
    return;
  }
  if (phone && one<{ id: string }>('SELECT id FROM users WHERE phone = ?', phone)) {
    res.status(409).json({ error: 'phone_taken', message: '该手机号已注册' });
    return;
  }

  const id = uid();
  const createdAt = now();
  const trialEndsAt = plan === 'trial' ? trialEndsAtFrom(createdAt) : null;
  const meta = clientMeta(req);

  try {
    transaction(() => {
      exec(
        `INSERT INTO users
          (id, email, name, password_hash, plan, status, phone, trial_ends_at, terms_accepted_at, email_verified_at, account_kind, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'customer', ?)`,
        id, email, name, hashPassword(password), plan, status, phone, trialEndsAt, createdAt,
      );
      recordAudit({
        admin,
        action: 'user.create',
        targetType: 'user',
        targetId: id,
        before: null,
        after: { email, name, plan, status, phone: maskPhone(phone), trialEndsAt },
        reason,
        ...meta,
      });
    });
  } catch (error) {
    const text = String((error as Error).message).toLowerCase();
    if (text.includes('unique') || text.includes('constraint')) {
      const phoneConflict = text.includes('phone');
      res.status(409).json({
        error: phoneConflict ? 'phone_taken' : 'email_taken',
        message: phoneConflict ? '该手机号已注册' : '该邮箱已注册',
      });
      return;
    }
    throw error;
  }

  const row = one<UserRow>(`${USER_SELECT} WHERE u.id = ?`, id);
  if (!row) {
    res.status(500).json({ error: 'create_failed', message: '用户创建后读取失败，请刷新列表' });
    return;
  }
  res.status(201).json(toSummary(row, can(admin.role, 'user:read:pii')));
}));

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

  const total = one<{ n: number }>(`SELECT COUNT(*) AS n FROM customer_users u ${whereSql}`, ...params)?.n ?? 0;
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

  const target = one<{ id: string; plan: string }>('SELECT id, plan FROM customer_users WHERE id = ?', req.params.id);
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
  const { name, phone, plan, status, reason } = parsed.data;

  const target = one<{ id: string; email: string; name: string; plan: string; status: string; phone: string | null }>(
    'SELECT id, email, name, plan, status, phone FROM customer_users WHERE id = ?', req.params.id,
  );
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '用户不存在' });
    return;
  }

  if (phone !== undefined && !can(admin.role, 'user:read:pii')) {
    res.status(403).json({ error: 'forbidden', message: '当前角色不能修改手机号' });
    return;
  }

  const nextName = name ?? target.name;
  const nextPhone = phone !== undefined ? phone : target.phone;
  const nextPlan = plan ?? target.plan;
  const nextStatus = status ?? target.status;
  const profileChanged = nextName !== target.name || nextPhone !== target.phone;
  const planChanged = nextPlan !== target.plan;
  const statusChanged = nextStatus !== target.status;

  if (phone && phone !== target.phone
    && one<{ id: string }>('SELECT id FROM users WHERE phone = ? AND id <> ?', phone, target.id)) {
    res.status(409).json({ error: 'phone_taken', message: '该手机号已被其他账号使用' });
    return;
  }

  // 幂等：提交与现状相同的值不写审计，避免日志里出现"改了但没改"的噪声
  if (!profileChanged && !planChanged && !statusChanged) {
    res.json({
      ok: true, id: target.id, name: nextName, plan: nextPlan, status: nextStatus,
      ...(can(admin.role, 'user:read:pii') ? { phone: nextPhone } : {}),
    });
    return;
  }

  const meta = clientMeta(req);
  try {
    transaction(() => {
      // 业务写入与审计同事务：审计写失败会一起回滚，不会出现"改了但没留痕"
      if (profileChanged) {
        exec('UPDATE users SET name = ?, phone = ? WHERE id = ?', nextName, nextPhone, target.id);
        recordAudit({
          admin,
          action: 'user.profile.change',
          targetType: 'user',
          targetId: target.id,
          before: { name: target.name, phone: maskPhone(target.phone) },
          after: { name: nextName, phone: maskPhone(nextPhone) },
          reason,
          ...meta,
        });
      }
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
  } catch (error) {
    if (String((error as Error).message).toLowerCase().includes('unique')) {
      res.status(409).json({ error: 'phone_taken', message: '该手机号已被其他账号使用' });
      return;
    }
    throw error;
  }

  res.json({
    ok: true, id: target.id, name: nextName, plan: nextPlan, status: nextStatus,
    ...(can(admin.role, 'user:read:pii') ? { phone: nextPhone } : {}),
  });
}));

/**
 * 删除用户：必须再次输入完整邮箱，且存在订单记录时拒绝。
 * 财务记录优先于账号删除；有订单的用户只能停用，不能把 orders / billing_events 一起带走。
 * llm_calls / events / feedback / prompt_eval_runs / mail_outbox / billing_events 没有级联外键，需显式清理。
 */
adminUsersRouter.delete('/:id', requirePermission('user:write'), asyncHandler(async (req, res) => {
  const admin = req.admin!;
  const parsed = deleteSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const target = one<UserRow>(`${USER_SELECT} WHERE u.id = ?`, req.params.id);
  if (!target) {
    res.status(404).json({ error: 'not_found', message: '用户不存在' });
    return;
  }
  if (target.email.toLowerCase() !== parsed.data.confirmEmail) {
    res.status(400).json({ error: 'email_mismatch', message: '确认邮箱与账号邮箱不一致' });
    return;
  }

  const orderCount = one<{ n: number }>('SELECT COUNT(*) AS n FROM orders WHERE user_id = ?', target.id)?.n ?? 0;
  if (orderCount > 0) {
    res.status(409).json({
      error: 'user_has_orders',
      message: '该用户存在订单记录，不能删除；请改为停用账号以保留财务凭证',
    });
    return;
  }

  const activeJobs = one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND status IN ('queued', 'running')",
    target.id,
  )?.n ?? 0;
  if (activeJobs > 0) {
    res.status(409).json({
      error: 'user_has_active_jobs',
      message: '该用户还有排队或运行中的生成任务，请等待任务结束或取消后再删除',
    });
    return;
  }

  const meta = clientMeta(req);
  transaction(() => {
    recordAudit({
      admin,
      action: 'user.delete',
      targetType: 'user',
      targetId: target.id,
      before: {
        email: target.email,
        name: target.name,
        plan: target.plan,
        status: target.status,
        books: target.books,
        chapters: target.chapters,
        words: target.words,
      },
      after: null,
      reason: parsed.data.reason,
      ...meta,
    });
    exec('DELETE FROM llm_calls WHERE user_id = ?', target.id);
    exec('DELETE FROM events WHERE user_id = ?', target.id);
    exec('DELETE FROM feedback WHERE user_id = ?', target.id);
    exec('DELETE FROM prompt_eval_runs WHERE user_id = ?', target.id);
    exec('DELETE FROM mail_outbox WHERE user_id = ?', target.id);
    exec('DELETE FROM billing_events WHERE user_id = ?', target.id);
    exec('DELETE FROM users WHERE id = ?', target.id);
  });

  res.json({ ok: true, id: target.id });
}));