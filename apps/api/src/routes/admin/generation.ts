/**
 * 后台生成任务排障：列表、详情、失败章节重试。
 *
 * 重试只对 failed 任务、且有 chapterIndex 的失败明细生效；复用 enqueueChapter，
 * 保留原有配额/幂等/调度逻辑，不绕过队列。
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { requireAdmin, requirePermission } from '../../admin/session';
import { many, one, parseJson } from '../../db';
import { enqueueChapter } from '../../generation';

export const adminGenerationRouter = Router();

adminGenerationRouter.use(requireAdmin);

const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
const JOB_TYPES = ['canon', 'volume', 'chapter'] as const;

interface JobFailure {
  chapterIndex: number | null;
  message: string;
  at: string;
}

const querySchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  status: z.enum(JOB_STATUSES).optional(),
  type: z.enum(JOB_TYPES).optional(),
  bookId: z.string().trim().min(1).max(80).optional(),
  userId: z.string().trim().min(1).max(80).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(20),
});

const retrySchema = z.object({
  reason: z.string().trim().min(2).max(200).optional(),
}).strict('只接受 reason 字段');

interface JobRow {
  id: string;
  user_id: string;
  user_email: string;
  book_id: string;
  book_title: string;
  type: string;
  volume_index: number;
  chapter_index: number | null;
  status: string;
  total: number;
  completed: number;
  failed: number;
  stage: string;
  message: string;
  error: string | null;
  error_code: string | null;
  failures: string;
  created_at: string;
  updated_at: string;
}

const JOB_SELECT = `
  SELECT j.id, j.user_id, u.email AS user_email, j.book_id, b.title AS book_title,
         j.type, j.volume_index, j.chapter_index, j.status, j.total, j.completed, j.failed,
         j.stage, j.message, j.error, j.error_code, j.failures, j.created_at, j.updated_at
  FROM jobs j
  JOIN users u ON u.id = j.user_id
  JOIN books b ON b.id = j.book_id
`;

function toJob(row: JobRow) {
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: row.user_email,
    bookId: row.book_id,
    bookTitle: row.book_title,
    type: row.type,
    volumeIndex: row.volume_index,
    chapterIndex: row.chapter_index,
    status: row.status,
    total: row.total,
    completed: row.completed,
    failed: row.failed,
    stage: row.stage,
    message: row.message,
    error: row.error,
    errorCode: row.error_code,
    failures: parseJson<JobFailure[]>(row.failures, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function queryStrings(query: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

adminGenerationRouter.get('/', requirePermission('generation:read'), (req, res) => {
  const parsed = querySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { q, status, type, bookId, userId, from, to, page } = parsed.data;
  const pageSize = Math.min(parsed.data.pageSize, 100);

  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push('(j.id LIKE ? OR u.email LIKE ? OR b.title LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (status) { where.push('j.status = ?'); params.push(status); }
  if (type) { where.push('j.type = ?'); params.push(type); }
  if (bookId) { where.push('j.book_id = ?'); params.push(bookId); }
  if (userId) { where.push('j.user_id = ?'); params.push(userId); }
  if (from) { where.push('j.created_at >= ?'); params.push(from); }
  if (to) { where.push('j.created_at <= ?'); params.push(to); }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const total = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM jobs j JOIN users u ON u.id = j.user_id JOIN books b ON b.id = j.book_id ${whereSql}`,
    ...params,
  )?.n ?? 0;

  const rows = many<JobRow>(
    `${JOB_SELECT} ${whereSql}
     ORDER BY j.created_at DESC, j.id DESC
     LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({ items: rows.map(toJob), total, page, pageSize });
});

adminGenerationRouter.get('/:id', requirePermission('generation:read'), (req, res) => {
  const row = one<JobRow>(`${JOB_SELECT} WHERE j.id = ?`, req.params.id);
  if (!row) {
    res.status(404).json({ error: 'not_found', message: '任务不存在' });
    return;
  }
  res.json(toJob(row));
});

/**
 * 重试失败章节：只接受 failed 的 volume/chapter 任务，且 failures 里必须有 chapterIndex。
 * canon 任务不是"章节失败"，返回 400；无失败明细返回 409，避免空重试。
 */
adminGenerationRouter.post('/:id/retry', requirePermission('generation:write'), (req, res) => {
  const admin = req.admin!;
  const parsed = retrySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const job = one<JobRow>(`${JOB_SELECT} WHERE j.id = ?`, req.params.id);
  if (!job) {
    res.status(404).json({ error: 'not_found', message: '任务不存在' });
    return;
  }
  if (job.status !== 'failed') {
    res.status(409).json({ error: 'not_failed', message: '只有失败任务才能重试' });
    return;
  }
  if (job.type !== 'volume' && job.type !== 'chapter') {
    res.status(400).json({ error: 'unsupported_job_type', message: '该任务类型不支持章节重试' });
    return;
  }

  const failures = parseJson<JobFailure[]>(job.failures, []);
  const chapterIndexes = [...new Set(
    failures
      .map((failure) => failure.chapterIndex)
      .filter((index): index is number => typeof index === 'number' && Number.isInteger(index) && index > 0),
  )];

  if (chapterIndexes.length === 0) {
    res.status(409).json({ error: 'no_failed_chapters', message: '没有可重试的失败章节' });
    return;
  }

  const retried = chapterIndexes.map((chapterIndex) => {
    const existing = one<{ id: string }>(
      'SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?', job.book_id, chapterIndex,
    );
    const jobId = enqueueChapter(
      job.user_id, job.book_id, job.volume_index, chapterIndex, existing ? 'regen' : 'new',
    );
    return { chapterIndex, jobId };
  });

  const meta = clientMeta(req);
  recordAudit({
    admin,
    action: 'job.retry',
    targetType: 'generation',
    targetId: job.id,
    before: { status: job.status, failed: job.failed },
    after: { retried: retried.map((item) => item.chapterIndex) },
    reason: parsed.data.reason,
    ...meta,
  });

  res.json({ ok: true, jobId: job.id, retried });
});