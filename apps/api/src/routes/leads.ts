import { Router } from 'express';
import { z } from 'zod';
import { now, uid } from '../db';
import { store } from '../data';
import { asyncHandler } from '../http';
import { rateLimit } from '../rate-limit';
import { logger } from '../logger';

/**
 * 落地页留资：公开接口，不需要登录。
 *
 * 幂等语义：同一邮箱重复提交返回 200 + duplicated，既不报错也不透露「该邮箱是否已注册」，
 * 避免变成账号枚举接口。并发下靠 UNIQUE(email) 兜底，捕获约束冲突后走同一分支。
 */
export const leadsRouter = Router();

const leadSchema = z.object({
  email: z.string().trim().toLowerCase().email('邮箱格式不正确').max(120),
  company: z.string().trim().max(60).optional().default(''),
  name: z.string().trim().max(24).optional().default(''),
});

leadsRouter.post('/', rateLimit({ windowMs: 60_000, max: 5 }), asyncHandler(async (req, res) => {
  const parsed = leadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { email, company, name } = parsed.data;
  const existing = await store.one<{ id: string }>('SELECT id FROM leads WHERE email = ?', email);
  if (existing) {
    res.json({ ok: true, duplicated: true });
    return;
  }

  try {
    await store.exec(
      'INSERT INTO leads (id, email, company, name, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      uid(), email, company, name, 'landing', now(),
    );
  } catch (error) {
    if (/unique|constraint/i.test((error as Error).message)) {
      res.json({ ok: true, duplicated: true });
      return;
    }
    throw error;
  }

  // 只记来源，不把邮箱写进日志（PII）
  logger.info('lead_captured', { source: 'landing' });
  res.status(201).json({ ok: true });
}));
