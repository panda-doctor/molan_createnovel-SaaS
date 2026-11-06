/**
 * 管理员操作审计。
 *
 * 原则：**资金与权限类操作必须与业务写入同一个事务**。旁路写失败的审计等于没有审计，
 * 所以 recordAudit 在出错时抛出，由调用方决定是否回滚（transaction() 内调用即可）。
 * 普通查询不审计，避免日志被读操作淹没。
 */
import { exec, now, uid } from '../db';
import { logger } from '../logger';
import type { AdminContext } from './session';

export interface AuditInput {
  admin: Pick<AdminContext, 'id' | 'email'>;
  /** 动作标识，如 user.plan.change / order.refund_mark / prompt.activate */
  action: string;
  targetType: 'user' | 'order' | 'prompt' | 'feedback' | 'lead' | 'admin' | 'system'
    | 'moderation' | 'generation' | 'chapter';
  targetId: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
  ua?: string;
  /** 变更理由（改方案、补额度这类操作要求填写） */
  reason?: string;
}

export interface AuditRow {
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

function toJson(value: unknown): string | null {
  if (value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ unserializable: true });
  }
}

/** 写入审计行。失败会抛出——请放在 transaction() 内，让业务写入一起回滚。 */
export function recordAudit(input: AuditInput): void {
  exec(
    `INSERT INTO admin_audit_logs
       (id, admin_id, admin_email, action, target_type, target_id, before_json, after_json, reason, ip, ua, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(),
    input.admin.id,
    input.admin.email,
    input.action,
    input.targetType,
    input.targetId,
    toJson(input.before),
    toJson(input.after),
    input.reason ?? '',
    input.ip ?? null,
    input.ua ?? null,
    now(),
  );
}

/** 登录失败等"还没有管理员上下文"的审计：只记邮箱与来源。 */
export function recordAnonymousAudit(input: {
  email: string;
  action: string;
  ip?: string;
  ua?: string;
  reason?: string;
}): void {
  try {
    exec(
      `INSERT INTO admin_audit_logs
         (id, admin_id, admin_email, action, target_type, target_id, before_json, after_json, reason, ip, ua, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
      uid(),
      'anonymous',
      input.email.slice(0, 160),
      input.action,
      'admin',
      'anonymous',
      input.reason ?? '',
      input.ip ?? null,
      input.ua ?? null,
      now(),
    );
  } catch (error) {
    // 登录失败路径不能因为审计写不进去就抛给调用方
    logger.warn('admin_audit_anonymous_failed', { message: (error as Error).message.slice(0, 160) });
  }
}

export function clientMeta(req: { ip?: string; headers: Record<string, unknown> }): { ip: string; ua: string } {
  const ua = typeof req.headers['user-agent'] === 'string' ? (req.headers['user-agent'] as string) : '';
  return { ip: req.ip ?? '', ua: ua.slice(0, 200) };
}