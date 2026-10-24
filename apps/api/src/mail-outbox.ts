import { config } from './config';
import { exec, many, now, one, run, uid } from './db';
import { logger } from './logger';
import { jobDoneMail } from './mail-templates';
import { sendMail } from './mailer';

/**
 * 邮件发件箱：注册/重置/任务完成/支付收据统一入队，worker 异步投递。
 * SMTP 不可用时不影响主流程，失败按 1/5/30/120 分钟退避，5 次后标记 failed。
 */

export interface EnqueueMailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  kind: 'verification' | 'reset_password' | 'job_done' | 'payment_receipt';
  dedupeKey?: string;
  userId?: string | null;
}

const BACKOFF_MINUTES = [1, 5, 30, 120];
const MAX_ATTEMPTS = 5;

export function enqueueMail(input: EnqueueMailInput): string | null {
  const id = uid();
  const timestamp = now();
  const changes = run(
    `INSERT OR IGNORE INTO mail_outbox
      (id, user_id, to_email, subject, text_body, html_body, kind, dedupe_key, status, attempts, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?)`,
    id, input.userId ?? null, input.to, input.subject, input.text, input.html ?? null,
    input.kind, input.dedupeKey ?? null, timestamp, timestamp, timestamp,
  );
  return changes > 0 ? id : null;
}

export interface OutboxProcessResult {
  processed: number;
  sent: number;
  failed: number;
}

export async function processOutbox(limit = 20): Promise<OutboxProcessResult> {
  const due = many<{
    id: string; to_email: string; subject: string; text_body: string; html_body: string | null; attempts: number;
  }>(
    `SELECT id, to_email, subject, text_body, html_body, attempts FROM mail_outbox
     WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY created_at ASC LIMIT ?`,
    now(), limit,
  );

  let sent = 0;
  let failed = 0;
  for (const mail of due) {
    // 抢占：只有仍为 queued 的记录才会被本 worker 发送
    const locked = run("UPDATE mail_outbox SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'queued'", now(), mail.id);
    if (locked === 0) continue;

    const ok = await sendMail({
      to: mail.to_email,
      subject: mail.subject,
      text: mail.text_body,
      html: mail.html_body ?? undefined,
    });

    if (ok) {
      sent += 1;
      exec(
        "UPDATE mail_outbox SET status = 'sent', attempts = attempts + 1, sent_at = ?, last_error = NULL, updated_at = ? WHERE id = ?",
        now(), now(), mail.id,
      );
    } else {
      failed += 1;
      const attempts = mail.attempts + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;
      const backoff = BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)];
      exec(
        `UPDATE mail_outbox SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?`,
        exhausted ? 'failed' : 'queued',
        attempts,
        'send_failed',
        new Date(Date.now() + backoff * 60_000).toISOString(),
        now(),
        mail.id,
      );
    }
  }

  return { processed: due.length, sent, failed };
}

/** 健康检查：排队数量与最老一条的等待时长。 */
export function outboxStats(): { queued: number; oldestQueuedMinutes: number | null } {
  const row = one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM mail_outbox WHERE status = 'queued'",
  );
  const oldest = one<{ created_at: string }>(
    "SELECT created_at FROM mail_outbox WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1",
  );
  const minutes = oldest
    ? Math.max(0, Math.round((Date.now() - new Date(oldest.created_at).getTime()) / 60_000))
    : null;
  return { queued: row?.n ?? 0, oldestQueuedMinutes: minutes };
}

/**
 * 任务完成通知：只发给已验证邮箱且开启开关的用户，失败静默转 outbox。
 * dedupeKey 保证同一任务重复回调只发一封。
 */
export function enqueueJobDoneMail(input: {
  userId: string;
  jobId: string;
  bookTitle: string;
  volumeIndex?: number;
  chapterIndex?: number;
  failed?: number;
}): void {
  const user = one<{ email: string; email_verified_at: string | null; email_notify_jobs: number }>(
    'SELECT email, email_verified_at, email_notify_jobs FROM users WHERE id = ?', input.userId,
  );
  if (!user || !user.email_verified_at || user.email_notify_jobs !== 1) return;

  const rendered = jobDoneMail({
    bookTitle: input.bookTitle,
    volumeIndex: input.volumeIndex,
    chapterIndex: input.chapterIndex,
    failed: input.failed,
  });
  enqueueMail({
    to: user.email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    kind: 'job_done',
    dedupeKey: `job_done:${input.jobId}`,
    userId: input.userId,
  });
}

export function mailTransportInfo(): { transport: string; configured: boolean } {
  if (config.mailTransport === 'smtp') {
    return { transport: 'smtp', configured: Boolean(config.mailHost && config.mailFrom) };
  }
  return { transport: config.mailTransport, configured: true };
}

export function logOutboxFailure(error: unknown): void {
  logger.warn('mail_outbox_failed', { message: (error as Error).message.slice(0, 200) });
}
