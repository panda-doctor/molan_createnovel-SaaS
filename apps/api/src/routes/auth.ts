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

export const authRouter = Router();

const credentialsSchema = z.object({
  email: z.string().email('邮箱格式不正确'),
  password: z.string().min(8, '密码至少 8 位'),
  name: z.string().min(1).max(24).optional(),
});

authRouter.post('/register', rateLimit({ windowMs: 60_000, max: 10 }), asyncHandler(async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }
  const { email, password } = parsed.data;
  const name = parsed.data.name ?? email.split('@')[0];
  const exists = await store.one<{ id: string }>('SELECT id FROM users WHERE email = ?', email.toLowerCase());
  if (exists) {
    res.status(409).json({ error: 'email_taken', message: '该邮箱已注册' });
    return;
  }
  const id = uid();
  await store.exec(
    'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    id, email.toLowerCase(), name, hashPassword(password), now(),
  );
  res.cookie(SESSION_COOKIE, signSession(id), {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: SESSION_TTL_MS,
  });
  logEvent(id, 'user_registered', { email });
  res.status(201).json({ id, email: email.toLowerCase(), name, plan: 'trial' });
}));

authRouter.post('/login', rateLimit({ windowMs: 60_000, max: 12 }), asyncHandler(async (req, res) => {
  const parsed = z.object({ email: z.string().email(), password: z.string() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: '请输入邮箱与密码' });
    return;
  }
  const user = await store.one<{ id: string; email: string; name: string; password_hash: string; plan: string }>(
    'SELECT id, email, name, password_hash, plan FROM users WHERE email = ?', parsed.data.email.toLowerCase(),
  );
  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    logger.warn('login_failed', { email: parsed.data.email });
    res.status(401).json({ error: 'bad_credentials', message: '邮箱或密码错误' });
    return;
  }
  await store.exec(
    'INSERT INTO events (id, user_id, name, props, created_at) VALUES (?, ?, ?, ?, ?)',
    uid(), user.id, 'user_login', '{}', now(),
  );
  res.cookie(SESSION_COOKIE, signSession(user.id), {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: SESSION_TTL_MS,
  });
  res.json({ id: user.id, email: user.email, name: user.name, plan: user.plan });
}));

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE);
  res.json({ ok: true });
});

authRouter.get('/me', asyncHandler(async (req, res) => {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const keyRow = await store.one<{ last4: string; status: string; updated_at: string }>(
    'SELECT last4, status, updated_at FROM api_keys WHERE user_id = ?', user.id,
  );
  const usage = await store.one<{ calls: number; chars: number }>(
    'SELECT COUNT(*) AS calls, COALESCE(SUM(completion_chars), 0) AS chars FROM llm_calls WHERE user_id = ? AND created_at > ?',
    user.id, new Date(Date.now() - 30 * 86400_000).toISOString(),
  );
  const bookCount = (await store.one<{ n: number }>('SELECT COUNT(*) AS n FROM books WHERE user_id = ?', user.id))?.n ?? 0;
  res.json({
    ...user,
    bookCount,
    hasKey: Boolean(keyRow && keyRow.status === 'active'),
    keyMasked: keyRow ? `sk-••••••••${keyRow.last4}` : null,
    keyUpdatedAt: keyRow?.updated_at ?? null,
    usage: { calls: usage?.calls ?? 0, outputChars: usage?.chars ?? 0 },
  });
}));

export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get('/notifications', asyncHandler(async (req, res) => {
  const rows = await store.many<Record<string, unknown>>(
    'SELECT id, kind, title, body, read, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
    req.user!.id,
  );
  res.json(rows);
}));

meRouter.post('/notifications/read', asyncHandler(async (req, res) => {
  await store.exec('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user!.id);
  res.json({ ok: true });
}));
