/**
 * 后台审计查询（只读）。
 *
 * 审计写入在 admin/audit.ts，与业务写同事务；这里只提供检索，不提供改/删。
 * 权限：audit:read（当前仅 super_admin）。
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requirePermission } from '../../admin/session';
import { many, one } from '../../db';

export const adminAuditRouter = Router();

adminAuditRouter.use(requireAdmin);

const TARGET_TYPES = [
  'user', 'order', 'prompt', 'feedback', 'lead', 'admin', 'system',
  'moderation', 'generation', 'chapter',
] as const;

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).default(20),
  adminId: z.string().trim().min(1).max(80).optional(),
  action: z.string().trim().min(1).max(80).optional(),
  targetType: z.enum(TARGET_TYPES).optional(),
  targetId: z.string().trim().min(1).max(120).optional(),
  from: z.string().trim().min(1).max(40).optional(),
  to: z.string().trim().min(1).max(40).optional(),
});

interface AuditRow {
  id: string;
  admin_id: string;
  admin_email: string;
  action: string;
  target_type: string;
  target_id: string;
  before_json: string | null;
  after_json: string | null;
  reason: string;
  ip: string | null;
  ua: string | null;
  created_at: string;
}

function parseJsonValue(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** 只取单值字符串参数：重复参数/空串忽略，交给 schema 用默认值。 */
function queryStrings(query: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim();
  }
  return result;
}

adminAuditRouter.get('/', requirePermission('audit:read'), (req, res) => {
  const parsed = querySchema.safeParse(queryStrings(req.query));
  if (!parsed.success) {
    res.status(400).json({ error: 'invalid_input', message: parsed.error.issues[0].message });
    return;
  }

  const { page, adminId, action, targetType, targetId, from, to } = parsed.data;
  const pageSize = Math.min(parsed.data.pageSize, 100);

  const where: string[] = [];
  const params: unknown[] = [];
  if (adminId) { where.push('admin_id = ?'); params.push(adminId); }
  if (action) { where.push('action = ?'); params.push(action); }
  if (targetType) { where.push('target_type = ?'); params.push(targetType); }
  if (targetId) { where.push('target_id = ?'); params.push(targetId); }
  if (from) { where.push('created_at >= ?'); params.push(from); }
  if (to) { where.push('created_at <= ?'); params.push(to); }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const total = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM admin_audit_logs ${whereSql}`, ...params,
  )?.n ?? 0;

  const rows = many<AuditRow>(
    `SELECT id, admin_id, admin_email, action, target_type, target_id,
            before_json, after_json, reason, ip, ua, created_at
       FROM admin_audit_logs ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
    ...params, pageSize, (page - 1) * pageSize,
  );

  res.json({
    items: rows.map((row) => ({
      id: row.id,
      adminId: row.admin_id,
      adminEmail: row.admin_email,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      before: parseJsonValue(row.before_json),
      after: parseJsonValue(row.after_json),
      reason: row.reason,
      ip: row.ip,
      ua: row.ua,
      createdAt: row.created_at,
    })),
    total,
    page,
    pageSize,
  });
});