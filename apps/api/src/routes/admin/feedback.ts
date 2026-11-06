/**
 * 后台质量反馈：列表 + 处理状态。
 *
 * 反馈是用户对章节"有用/无用"的评价；后台只改处理状态与结论，不改用户原话。
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { requireAdmin, requirePermission } from '../../admin/session';
import { exec, many, now, one, transaction } from '../../db';

export const adminFeedbackRouter = Router();

adminFeedbackRouter.use(requireAdmin);

const FEEDBACK_STATUSES = ['open', 'resolved', 'ignored'] as const;
const VERDICTS = ['useful', 'useless'] as const;

const querySchema = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  verdict: z.enum(VERDICTS).optional(),
  userId: z.string().trim().min(1).max(80).optional(),
  chapterId: z.string().trim().min(1).max(80).optional(),
  q: z.string().trim().min(1).max(120).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(20),
});

const patchSchema = z.object({
  status: z.enum(FEEDBACK_STATUSES, { errorMap: () => ({ message: 'status 只能是 open/resolved/ignored' }) }),
  resolution: z.string().trim().max(500, '处理结论最多 500 字').optional(),
  reason: z.string({ required_error: '请填写变更理由（2–200 字）' }).trim()
    .min(2, '理由至少 2 个字').max(200, '理由最多 200 字'),
}).strict('只接受 status / resolution / reason 三个字段');

interface FeedbackRow {
  id: string;
  user_id: string;
  user_email: string;
  chapter_id: string;
  chapter_index: number | null;
  chapter_title: string | null;
  verdict: string;
  reason: string;
  status: string;
  handled_by: string | null;
  handled_at: string | null;
  resolution: string | null;
  created_at: string;
}

const FEEDBACK_SELECT = `
  SELECT f.id, f.user_id, u.email AS user_email, f.chapter_id,
         c.chapter_index, c.title AS chapter_title,
         f.verdict, f.reason, f.status, f.handled_by, f.handled_at, f.resolution, f.created_at
  FROM feedback f
  JOIN users u ON u.id = f.user_id
  LEFT JOIN chapters c ON c.id = f.chapter_id
`;

function toFeedback(row: FeedbackRow) {
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: row.user_email,
    chapterId: row.chapter_id,
    chapterIndex: row.chapter_index,
    chapterTitle: row.chapter_title,
    verdict: row.verdict,
    reason: row.reason,
    status: row.status,
    handledBy: row.handled_by,
    handledAt: row.handled_at,
    resolution: row.resolution,
    createdAt: row.created_at,
  };
}

function queryStrings(query: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

adminFeedbackRouter.get('/', requirePermission('feedback:read'), (req, res) => {
  const parsed = querySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { status, verdict, userId, chapterId, q, from, to, page } = parsed.data;
  const pageSize = Math.min(parsed.data.pageSize, 100);

  const where: string[] = [];
  const params: unknown[] = [];
  if (status) { where.push('f.status = ?'); params.push(status); }
  if (verdict) { where.push('f.verdict = ?'); params.push(verdict); }
  if (userId) { where.push('f.user_id = ?'); params.push(userId); }
  if (chapterId) { where.push('f.chapter_id = ?'); params.push(chapterId); }
  if (q) {
    where.push('(f.reason LIKE ? OR u.email LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like);
  }
  if (from) { where.push('f.created_at >= ?'); params.push(from); }
  if (to) { where.push('f.created_at <= ?'); params.push(to); }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const total = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM feedback f JOIN users u ON u.id = f.user_id ${whereSql}`,
    ...params,
  )?.n ?? 0;

  const rows = many<FeedbackRow>(
    `${FEEDBACK_SELECT} ${whereSql}
     ORDER BY f.created_at DESC, f.id DESC
     LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({ items: rows.map(toFeedback), total, page, pageSize });
});

adminFeedbackRouter.patch('/:id', requirePermission('feedback:write'), (req, res) => {
  const admin = req.admin!;
  const parsed = patchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const current = one<FeedbackRow>(`${FEEDBACK_SELECT} WHERE f.id = ?`, req.params.id);
  if (!current) {
    res.status(404).json({ error: 'not_found', message: '反馈不存在' });
    return;
  }

  const nextResolution = parsed.data.resolution ?? current.resolution ?? null;
  if (parsed.data.status !== 'open' && !nextResolution?.trim()) {
    res.status(400).json({ error: 'resolution_required', message: '标记为已处理/忽略时必须填写处理结论' });
    return;
  }
  if (parsed.data.status === current.status && nextResolution === current.resolution) {
    res.json({ ok: true, id: current.id, status: current.status, resolution: current.resolution });
    return;
  }

  const handledAt = now();
  const meta = clientMeta(req);
  transaction(() => {
    exec(
      'UPDATE feedback SET status = ?, handled_by = ?, handled_at = ?, resolution = ? WHERE id = ?',
      parsed.data.status, admin.email, handledAt, nextResolution, current.id,
    );
    recordAudit({
      admin,
      action: 'feedback.update',
      targetType: 'feedback',
      targetId: current.id,
      before: { status: current.status, resolution: current.resolution },
      after: { status: parsed.data.status, resolution: nextResolution },
      reason: parsed.data.reason,
      ...meta,
    });
  });

  res.json({
    ok: true,
    id: current.id,
    status: parsed.data.status,
    handledBy: admin.email,
    handledAt,
    resolution: nextResolution,
  });
});