/**
 * 后台企业线索：列表、跟进状态、CSV 导出。
 *
 * 线索来自 landing 表单，字段不含手机号；导出也只包含 email/company/name/source/status/notes。
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientMeta, recordAudit } from '../../admin/audit';
import { requireAdmin, requirePermission } from '../../admin/session';
import { exec, many, now, one, transaction } from '../../db';

export const adminLeadsRouter = Router();

adminLeadsRouter.use(requireAdmin);

const LEAD_STATUSES = ['new', 'contacted', 'converted', 'ignored'] as const;

const querySchema = z.object({
  status: z.enum(LEAD_STATUSES).optional(),
  source: z.string().trim().min(1).max(40).optional(),
  q: z.string().trim().min(1).max(120).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(20),
});

const patchSchema = z.object({
  status: z.enum(LEAD_STATUSES, { errorMap: () => ({ message: 'status 只能是 new/contacted/converted/ignored' }) }).optional(),
  notes: z.string().trim().max(1000, '备注最多 1000 字').optional(),
  reason: z.string({ required_error: '请填写变更理由（2–200 字）' }).trim()
    .min(2, '理由至少 2 个字').max(200, '理由最多 200 字'),
}).strict('只接受 status / notes / reason 三个字段').refine(
  (body) => body.status !== undefined || body.notes !== undefined,
  { message: 'status 与 notes 至少修改一项' },
);

interface LeadRow {
  id: string;
  email: string;
  company: string;
  name: string;
  source: string;
  status: string;
  notes: string;
  created_at: string;
}

function toLead(row: LeadRow) {
  return {
    id: row.id,
    email: row.email,
    company: row.company,
    name: row.name,
    source: row.source,
    status: row.status,
    notes: row.notes,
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

function filters(parsed: z.infer<typeof querySchema>): { whereSql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (parsed.status) { where.push('status = ?'); params.push(parsed.status); }
  if (parsed.source) { where.push('source = ?'); params.push(parsed.source); }
  if (parsed.q) {
    where.push('(email LIKE ? OR company LIKE ? OR name LIKE ?)');
    const like = `%${parsed.q}%`;
    params.push(like, like, like);
  }
  if (parsed.from) { where.push('created_at >= ?'); params.push(parsed.from); }
  if (parsed.to) { where.push('created_at <= ?'); params.push(parsed.to); }
  return { whereSql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '', params };
}

adminLeadsRouter.get('/', requirePermission('lead:read'), (req, res) => {
  const parsed = querySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const page = parsed.data.page;
  const pageSize = Math.min(parsed.data.pageSize, 100);
  const { whereSql, params } = filters(parsed.data);

  const total = one<{ n: number }>(`SELECT COUNT(*) AS n FROM leads ${whereSql}`, ...params)?.n ?? 0;
  const rows = many<LeadRow>(
    `SELECT id, email, company, name, source, status, notes, created_at
       FROM leads ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({ items: rows.map(toLead), total, page, pageSize });
});

/** CSV 防公式注入：以 = + - @ 开头的单元格加单引号前缀；引号/换行按 RFC4180 转义。 */
function csvCell(value: string): string {
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

adminLeadsRouter.get('/export', requirePermission('lead:read'), (req, res) => {
  const parsed = querySchema.omit({ page: true, pageSize: true }).safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { whereSql, params } = filters({
    ...parsed.data, page: 1, pageSize: 20,
  });
  const rows = many<LeadRow>(
    `SELECT id, email, company, name, source, status, notes, created_at
       FROM leads ${whereSql} ORDER BY created_at DESC, id DESC`,
    ...params,
  );

  const header = ['email', 'company', 'name', 'source', 'status', 'notes', 'createdAt'];
  const lines = [
    header.join(','),
    ...rows.map((row) => [
      row.email, row.company, row.name, row.source, row.status, row.notes, row.created_at,
    ].map(csvCell).join(',')),
  ];

  const filename = `leads-${now().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  // BOM 让 Excel 正确识别中文
  res.send(`\uFEFF${lines.join('\r\n')}\r\n`);
});

adminLeadsRouter.patch('/:id', requirePermission('lead:write'), (req, res) => {
  const admin = req.admin!;
  const parsed = patchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const current = one<LeadRow>(
    'SELECT id, email, company, name, source, status, notes, created_at FROM leads WHERE id = ?',
    req.params.id,
  );
  if (!current) {
    res.status(404).json({ error: 'not_found', message: '线索不存在' });
    return;
  }

  const nextStatus = parsed.data.status ?? current.status;
  const nextNotes = parsed.data.notes ?? current.notes;
  if (nextStatus === current.status && nextNotes === current.notes) {
    res.json({ ok: true, id: current.id, status: current.status, notes: current.notes });
    return;
  }

  const meta = clientMeta(req);
  transaction(() => {
    exec('UPDATE leads SET status = ?, notes = ? WHERE id = ?', nextStatus, nextNotes, current.id);
    recordAudit({
      admin,
      action: 'lead.update',
      targetType: 'lead',
      targetId: current.id,
      before: { status: current.status, notes: current.notes },
      after: { status: nextStatus, notes: nextNotes },
      reason: parsed.data.reason,
      ...meta,
    });
  });

  res.json({ ok: true, id: current.id, status: nextStatus, notes: nextNotes });
});