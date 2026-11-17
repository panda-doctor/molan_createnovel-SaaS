import { Router } from 'express';
import { z } from 'zod';
import { logEvent, now, uid } from '../db';
import { store } from '../data';
import { asyncHandler } from '../http';
import { hashPassword, signSession, verifyPassword } from '../crypto';
import { SESSION_COOKIE, SESSION_TTL_MS, config } from '../config';
import { currentUser, requireAuth } from '../auth';
import { rateLimit } from '../rate-limit';
import { logger } from '../logger';
import { consumeAuthToken, invalidateAuthTokens, issueAuthToken } from '../auth-tokens';
import { enqueueMail } from '../mail-outbox';
import { resetPasswordMail, verificationMail } from '../mail-templates';
import { isUnlimited, limitsForUser, trialEndsAtFrom, trialState } from '../plans';
import { AI_LABEL_VERSION } from '../ai-label';
import { moderationStatus } from '../moderation';
import { llmProviderOrDefault, maskedKey, resolveLlmModel } from '../llm-providers';
import { parseUsageRange, usageByBook, usageByModel, usageTotals, USAGE_PRICING } from '../usage';

export const authRouter = Router();

/** 拼出前端承载令牌的链接，避免邮箱客户端截断过长 query。 */
function mailLink(path: string, token: string): string {
  return `${config.webOrigin}${path}?token=${encodeURIComponent(token)}`;
}

/** 发送验证邮件；失败只记日志，不阻塞注册与重发接口。 */
async function sendVerificationEmail(userId: string, email: string): Promise<void> {
  const token = await issueAuthToken(userId, 'verify_email');
  const rendered = verificationMail(mailLink('/verify-email', token));
  enqueueMail({
    to: email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    kind: 'verification',
    userId,
  });
}

/** 手机号只做规范化与格式校验：+86/空格/短横线都归一为 11 位数字。 */
const phoneSchema = z
  .string()
  .transform((value) => value.replace(/[\s-]/g, '').replace(/^\+?86/, ''))
  .refine((value) => /^1[3-9]\d{9}$/.test(value), '请输入 11 位手机号');

const credentialsSchema = z.object({
  email: z.string().email('邮箱格式不正确'),
  password: z.string().min(8, '密码至少 8 位'),
  name: z.string().min(1).max(24).optional(),
  phone: phoneSchema,
  // 兼容旧客户端：不传不阻断注册；新前端始终传 true
  termsAccepted: z.boolean().optional(),
});

authRouter.post('/register', rateLimit({ windowMs: 60_000, max: 10 }), asyncHandler(async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const { email, password, phone } = parsed.data;
  const name = parsed.data.name ?? email.split('@')[0];
  const exists = await store.one<{ id: string }>('SELECT id FROM users WHERE email = ?', email.toLowerCase());
  if (exists) {
    res.status(409).json({ error: 'email_taken', message: '该邮箱已注册' });
    return;
  }
  // 防滥用：同一手机号只能注册一个账号（仅唯一校验，不做短信验证）
  const phoneOwner = await store.one<{ id: string }>('SELECT id FROM users WHERE phone = ?', phone);
  if (phoneOwner) {
    res.status(409).json({ error: 'phone_taken', message: '该手机号已注册，请直接登录' });
    return;
  }

  const id = uid();
  const createdAt = now();
  // 免费试用期从注册时刻起算 14 天
  const trialEndsAt = trialEndsAtFrom(createdAt);
  const termsAcceptedAt = parsed.data.termsAccepted ? createdAt : null;
  try {
    await store.exec(
      `INSERT INTO users (id, email, name, password_hash, phone, trial_ends_at, terms_accepted_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, email.toLowerCase(), name, hashPassword(password), phone, trialEndsAt, termsAcceptedAt, createdAt,
    );
  } catch (error) {
    // 并发注册时唯一索引兜底，避免把 500 抛给前端
    const text = String((error as Error).message).toLowerCase();
    if (text.includes('unique') || text.includes('constraint')) {
      const phoneConflict = text.includes('phone');
      res.status(409).json({
        error: phoneConflict ? 'phone_taken' : 'email_taken',
        message: phoneConflict ? '该手机号已注册，请直接登录' : '该邮箱已注册',
      });
      return;
    }
    throw error;
  }
  res.cookie(SESSION_COOKIE, signSession(id), {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: SESSION_TTL_MS,
  });
  logEvent(id, 'user_registered', { email, phone });
  // 不阻断注册：邮件通道未配置时（console/未接 SMTP）用户仍可正常使用
  void sendVerificationEmail(id, email.toLowerCase()).catch((error) => {
    logger.warn('verify_mail_failed', { userId: id, message: (error as Error).message });
  });
  res.status(201).json({
    id,
    email: email.toLowerCase(),
    name,
    plan: 'trial',
    phone,
    trialEndsAt,
    trialDaysLeft: 14,
    termsAcceptedAt,
  });
}));

/** 邮箱验证：令牌一次性，成功即写入 email_verified_at。 */
authRouter.post('/verify-email', rateLimit({ windowMs: 60_000, max: 10 }), asyncHandler(async (req, res) => {
  const parsed = z.object({ token: z.string().min(20) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '验证链接不完整' });
    return;
  }
  const userId = await consumeAuthToken(parsed.data.token, 'verify_email');
  if (!userId) {
    res.status(400).json({ error: 'invalid_token', message: '链接无效或已过期，请重新发送验证邮件' });
    return;
  }
  await store.exec('UPDATE users SET email_verified_at = ? WHERE id = ?', now(), userId);
  logEvent(userId, 'email_verified', {});
  res.json({ ok: true });
}));

/**
 * 忘记密码：无论邮箱是否存在都返回同一响应，避免变成账号枚举接口。
 * 令牌只通过邮件下发，响应体不含任何可用于判断账号存在与否的字段。
 */
authRouter.post('/forgot-password', rateLimit({ windowMs: 60_000, max: 5 }), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().email() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '邮箱格式不正确' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const user = await store.one<{ id: string; email: string }>('SELECT id, email FROM users WHERE email = ?', email);
  if (user) {
    const token = await issueAuthToken(user.id, 'reset_password');
    const rendered = resetPasswordMail(mailLink('/reset-password', token));
    enqueueMail({
      to: user.email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      kind: 'reset_password',
      userId: user.id,
    });
  }
  res.json({ ok: true });
}));

/** 重置密码：成功后作废该用户其余重置令牌，并清除当前会话。 */
authRouter.post('/reset-password', rateLimit({ windowMs: 60_000, max: 8 }), asyncHandler(async (req, res) => {
  const parsed = z.object({
    token: z.string().min(20),
    password: z.string().min(8, '密码至少 8 位').max(72),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const userId = await consumeAuthToken(parsed.data.token, 'reset_password');
  if (!userId) {
    res.status(400).json({ error: 'invalid_token', message: '链接无效或已过期，请重新申请' });
    return;
  }
  // 改密即吊销：密码变了，之前签发的所有会话都不该继续有效
  await store.exec(
    'UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    hashPassword(parsed.data.password), userId,
  );
  await invalidateAuthTokens(userId, 'reset_password');
  logEvent(userId, 'password_reset', {});
  res.clearCookie(SESSION_COOKIE);
  res.json({ ok: true });
}));

authRouter.post('/login', rateLimit({ windowMs: 60_000, max: 12 }), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().email(), password: z.string() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '请输入邮箱与密码' });
    return;
  }
  const user = await store.one<{
    id: string; email: string; name: string; password_hash: string; plan: string; status: string;
    session_epoch: number;
  }>(
    'SELECT id, email, name, password_hash, plan, status, session_epoch FROM users WHERE email = ?',
    parsed.data.email.toLowerCase(),
  );
  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    logger.warn('login_failed', { email: parsed.data.email });
    res.status(401).json({ error: 'bad_credentials', message: '邮箱或密码错误' });
    return;
  }
  // 停用账号只拦登录：密码校验通过后才提示"已停用"，避免把账号存在性暴露给不知道密码的人。
  // 已签发会话的失效由 currentUser 每请求校验 status 与 epoch 完成。
  if (user.status !== 'active') {
    logger.warn('login_blocked_disabled', { userId: user.id });
    res.status(403).json({ error: 'account_disabled', message: '账号已停用，请联系客服' });
    return;
  }
  await store.exec(
    'INSERT INTO events (id, user_id, name, props, created_at) VALUES (?, ?, ?, ?, ?)',
    uid(), user.id, 'user_login', '{}', now(),
  );
  res.cookie(SESSION_COOKIE, signSession(user.id, { epoch: user.session_epoch }), {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: SESSION_TTL_MS,
  });
  res.json({ id: user.id, email: user.email, name: user.name, plan: user.plan });
}));

authRouter.post('/logout', asyncHandler(async (req, res) => {
  // 登出必须吊销，而不只是清 Cookie：重放旧 token 也应 401
  const user = currentUser(req);
  if (user) {
    await store.exec('UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?', user.id);
  }
  res.clearCookie(SESSION_COOKIE);
  res.json({ ok: true });
}));

authRouter.get('/me', asyncHandler(async (req, res) => {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const keyRow = await store.one<{
    last4: string; status: string; updated_at: string; provider: string | null; model: string | null;
  }>(
    'SELECT last4, status, updated_at, provider, model FROM api_keys WHERE user_id = ?', user.id,
  );
  const keyProvider = llmProviderOrDefault(keyRow?.provider);
  const keyModel = resolveLlmModel(keyProvider, keyRow?.model);
  const usage = await store.one<{ calls: number; chars: number }>(
    'SELECT COUNT(*) AS calls, COALESCE(SUM(completion_chars), 0) AS chars FROM llm_calls WHERE user_id = ? AND created_at > ?',
    user.id, new Date(Date.now() - 30 * 86400_000).toISOString(),
  );
  const bookCount = (await store.one<{ n: number }>('SELECT COUNT(*) AS n FROM books WHERE user_id = ?', user.id))?.n ?? 0;
  const account = await store.one<{
    email_verified_at: string | null;
    email_notify_jobs: number;
    terms_accepted_at: string | null;
  }>(
    'SELECT email_verified_at, email_notify_jobs, terms_accepted_at FROM users WHERE id = ?', user.id,
  );
  const trial = trialState(user);
  const planLimits = limitsForUser(user);
  const moderation = moderationStatus();
  res.json({
    id: user.id,
    email: user.email,
    name: user.name,
    plan: user.plan,
    /** 内部账号：UI 据此显示“超级账号 · 无限制”并隐藏升级入口 */
    unlimited: isUnlimited(user),
    /** customer=普通客户；super=内部超级账号（后台用户管理不可见） */
    accountKind: user.account_kind === 'super' ? 'super' : 'customer',
    phone: user.phone,
    trialEndsAt: trial.endsAt,
    trialDaysLeft: trial.daysLeft,
    trialExpired: trial.expired,
    planExpiresAt: user.plan_expires_at ?? null,
    bookCount,
    // 新建页据此计算有效每卷章数与总卷数，避免前端硬编码方案上限
    limits: {
      books: planLimits.books,
      volumeSize: planLimits.volumeSize,
      chaptersPerDay: planLimits.chaptersPerDay,
    },
    emailVerified: Boolean(account?.email_verified_at),
    emailNotifyJobs: account?.email_notify_jobs !== 0,
    termsAcceptedAt: account?.terms_accepted_at ?? null,
    aiLabelVersion: AI_LABEL_VERSION,
    moderationProvider: moderation.provider,
    moderationConfigured: moderation.configured,
    hasKey: Boolean(keyRow && keyRow.status === 'active'),
    keyMasked: keyRow ? maskedKey(keyProvider, keyRow.last4) : null,
    keyProvider: keyRow ? keyProvider.id : null,
    keyProviderLabel: keyRow ? keyProvider.label : null,
    keyModel: keyRow ? keyModel : null,
    keyUpdatedAt: keyRow?.updated_at ?? null,
    usage: { calls: usage?.calls ?? 0, outputChars: usage?.chars ?? 0 },
  });
}));

export const meRouter = Router();
meRouter.use(requireAuth);

/**
 * 近 30 天（或指定区间）用量与费用汇总（P1-A）。
 * 费用是估算值（微元），未知模型只给 token；历史行没有 token 数据时用 legacyCalls 标出。
 */
meRouter.get('/usage', asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const range = parseUsageRange(req.query.from, req.query.to);
  res.json({
    from: range.from,
    to: range.to,
    ...USAGE_PRICING,
    totals: usageTotals(userId, range),
    byModel: usageByModel(userId, range),
    byBook: usageByBook(userId, range),
  });
}));

meRouter.get('/notifications', asyncHandler(async (req, res) => {
  const rows = await store.many<Record<string, unknown>>(
    'SELECT id, kind, title, body, link, read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
    req.user!.id,
  );
  res.json(rows);
}));

meRouter.post('/notifications/read', asyncHandler(async (req, res) => {
  await store.exec('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user!.id);
  res.json({ ok: true });
}));

/** 单条已读：通知被点击时调用；越权或不存在统一 404，不泄露他人通知是否存在。 */
meRouter.post('/notifications/:id/read', asyncHandler(async (req, res) => {
  const notification = await store.one<{ id: string }>(
    'SELECT id FROM notifications WHERE id = ? AND user_id = ?', req.params.id, req.user!.id,
  );
  if (!notification) {
    res.status(404).json({ error: 'not_found', message: '通知不存在' });
    return;
  }
  await store.exec('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?', notification.id, req.user!.id);
  res.json({ ok: true });
}));

/** 邮件偏好：任务完成邮件可关闭，验证/重置等安全邮件不受影响。 */
meRouter.patch('/preferences', asyncHandler(async (req, res) => {
  const parsed = z.object({ emailNotifyJobs: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: 'emailNotifyJobs 必须是布尔值' });
    return;
  }
  await store.exec(
    'UPDATE users SET email_notify_jobs = ? WHERE id = ?',
    parsed.data.emailNotifyJobs ? 1 : 0,
    req.user!.id,
  );
  logEvent(req.user!.id, 'preferences_updated', { emailNotifyJobs: parsed.data.emailNotifyJobs });
  res.json({ ok: true, emailNotifyJobs: parsed.data.emailNotifyJobs });
}));

/**
 * 补签当前协议：历史账号没有 terms_accepted_at 时使用。
 * 只更新时间戳，重复调用幂等，不产生额外审计事件。
 */
meRouter.post('/accept-terms', asyncHandler(async (req, res) => {
  const existing = await store.one<{ terms_accepted_at: string | null }>(
    'SELECT terms_accepted_at FROM users WHERE id = ?', req.user!.id,
  );
  if (existing?.terms_accepted_at) {
    res.json({ ok: true, termsAcceptedAt: existing.terms_accepted_at });
    return;
  }
  const acceptedAt = now();
  await store.exec('UPDATE users SET terms_accepted_at = ? WHERE id = ?', acceptedAt, req.user!.id);
  res.json({ ok: true, termsAcceptedAt: acceptedAt });
}));

/** 重发验证邮件：需要登录，已验证的账号直接返回状态，不重复发信。 */
meRouter.post('/verification-email', rateLimit({ windowMs: 60_000, max: 3 }), asyncHandler(async (req, res) => {
  const row = await store.one<{ email: string; email_verified_at: string | null }>(
    'SELECT email, email_verified_at FROM users WHERE id = ?', req.user!.id,
  );
  if (!row) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (row.email_verified_at) {
    res.json({ ok: true, alreadyVerified: true });
    return;
  }
  await sendVerificationEmail(req.user!.id, row.email);
  res.json({ ok: true });
}));

/**
 * 全量数据导出（个人信息可携带权）。
 * 只导出属于该账号的业务数据：不包含 password_hash、api_keys 密文与其他用户的记录。
 */
meRouter.get('/export', asyncHandler(async (req, res) => {
  const userId = req.user!.id;
  const user = await store.one<Record<string, unknown>>(
    'SELECT id, email, name, plan, created_at FROM users WHERE id = ?', userId,
  );
  const books = await store.many<Record<string, unknown>>(
    'SELECT * FROM books WHERE user_id = ? ORDER BY created_at', userId,
  );
  const volumes = await store.many<Record<string, unknown>>(
    'SELECT v.* FROM volumes v JOIN books b ON b.id = v.book_id WHERE b.user_id = ? ORDER BY v.book_id, v.volume_index', userId,
  );
  const chapters = await store.many<Record<string, unknown>>(
    'SELECT c.* FROM chapters c JOIN books b ON b.id = c.book_id WHERE b.user_id = ? ORDER BY c.book_id, c.chapter_index', userId,
  );
  const versions = await store.many<Record<string, unknown>>(
    'SELECT vv.* FROM chapter_versions vv JOIN chapters c ON c.id = vv.chapter_id JOIN books b ON b.id = c.book_id '
    + 'WHERE b.user_id = ? ORDER BY vv.chapter_id, vv.version_no', userId,
  );
  const notifications = await store.many<Record<string, unknown>>(
    'SELECT id, kind, title, body, read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at', userId,
  );
  const llmCalls = await store.many<Record<string, unknown>>(
    'SELECT id, job_id, chapter_index, model, prompt_chars, completion_chars, latency_ms, ok, created_at '
    + 'FROM llm_calls WHERE user_id = ? ORDER BY created_at', userId,
  );
  const feedback = await store.many<Record<string, unknown>>(
    'SELECT id, chapter_id, verdict, reason, created_at FROM feedback WHERE user_id = ? ORDER BY created_at', userId,
  );

  const exportedAt = now();
  logger.info('account_exported', { requestId: res.locals.requestId, userId, books: books.length, chapters: chapters.length });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="molan-export-${exportedAt.slice(0, 10)}.json"`,
  );
  res.json({
    exportedAt,
    schemaVersion: 1,
    user,
    books,
    volumes,
    chapters,
    chapterVersions: versions,
    notifications,
    llmCalls,
    feedback,
  });
}));

/**
 * 注销账号：必须再次输入密码，防止会话被劫持后一键删号。
 * llm_calls / events / feedback 没有外键，需要显式清理；其余表由 ON DELETE CASCADE 兜底。
 */
meRouter.delete('/', asyncHandler(async (req, res) => {
  const parsed = z.object({ password: z.string().min(1, '请输入当前密码') }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const userId = req.user!.id;
  const row = await store.one<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', userId);
  if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
    logger.warn('account_delete_rejected', { requestId: res.locals.requestId, userId });
    res.status(403).json({ error: 'invalid_password', message: '密码不正确' });
    return;
  }

  await store.exec('DELETE FROM llm_calls WHERE user_id = ?', userId);
  await store.exec('DELETE FROM events WHERE user_id = ?', userId);
  await store.exec('DELETE FROM feedback WHERE user_id = ?', userId);
  await store.exec('DELETE FROM users WHERE id = ?', userId);

  res.clearCookie(SESSION_COOKIE);
  logger.info('account_deleted', { requestId: res.locals.requestId, userId });
  res.json({ ok: true });
}));
