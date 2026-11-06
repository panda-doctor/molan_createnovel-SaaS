/**
 * 后台审核日志（只读）。
 *
 * 只返回哈希、分类与上下文 ID，不返回被审核原文/prompt；
 * 上下文由 moderation.ts 的 chapterId/jobId 写入，历史记录为空。
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requirePermission } from '../../admin/session';
import { many, one, parseJson } from '../../db';

export const adminModerationRouter = Router();

adminModerationRouter.use(requireAdmin);

const querySchema = z.object({
  userId: z.string().trim().min(1).max(80).optional(),
  scene: z.string().trim().min(1).max(40).optional(),
  provider: z.string().trim().min(1).max(40).optional(),
  decision: z.enum(['pass', 'review', 'block']).optional(),
  degraded: z.enum(['true', 'false', '1', '0']).optional(),
  chapterId: z.string().trim().min(1).max(80).optional(),
  jobId: z.string().trim().min(1).max(80).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(20),
});

interface ModerationRow {
  id: string;
  user_id: string;
  user_email: string;
  chapter_id: string | null;
  job_id: string | null;
  scene: string;
  provider: string;
  decision: string;
  categories: string;
  text_hash: string;
  latency_ms: number;
  degraded: number;
  created_at: string;
}

function queryStrings(query: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

adminModerationRouter.get('/', requirePermission('moderation:read'), (req, res) => {
  const parsed = querySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { userId, scene, provider, decision, degraded, chapterId, jobId, from, to, page } = parsed.data;
  const pageSize = Math.min(parsed.data.pageSize, 100);

  const where: string[] = [];
  const params: unknown[] = [];
  if (userId) { where.push('m.user_id = ?'); params.push(userId); }
  if (scene) { where.push('m.scene = ?'); params.push(scene); }
  if (provider) { where.push('m.provider = ?'); params.push(provider); }
  if (decision) { where.push('m.decision = ?'); params.push(decision); }
  if (degraded) { where.push('m.degraded = ?'); params.push(degraded === 'true' || degraded === '1' ? 1 : 0); }
  if (chapterId) { where.push('m.chapter_id = ?'); params.push(chapterId); }
  if (jobId) { where.push('m.job_id = ?'); params.push(jobId); }
  if (from) { where.push('m.created_at >= ?'); params.push(from); }
  if (to) { where.push('m.created_at <= ?'); params.push(to); }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const total = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM moderation_logs m ${whereSql}`,
    ...params,
  )?.n ?? 0;

  const rows = many<ModerationRow>(
    `SELECT m.id, m.user_id, u.email AS user_email, m.chapter_id, m.job_id,
            m.scene, m.provider, m.decision, m.categories, m.text_hash,
            m.latency_ms, m.degraded, m.created_at
       FROM moderation_logs m
       JOIN users u ON u.id = m.user_id
       ${whereSql}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({
    items: rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      userEmail: row.user_email,
      chapterId: row.chapter_id,
      jobId: row.job_id,
      scene: row.scene,
      provider: row.provider,
      decision: row.decision,
      categories: parseJson<string[]>(row.categories, []),
      textHash: row.text_hash,
      latencyMs: row.latency_ms,
      degraded: row.degraded === 1,
      createdAt: row.created_at,
    })),
    total,
    page,
    pageSize,
  });
});