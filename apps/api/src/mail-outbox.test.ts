import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/** 发件箱：去重、失败退避、恢复后重投。 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-mail-outbox-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';
process.env.MAIL_TRANSPORT = 'memory';

const { enqueueMail, processOutbox, outboxStats } = await import('./mail-outbox');
const { clearMemoryMailbox, memoryMailbox } = await import('./mailer');
const { config } = await import('./config');
const { exec } = await import('./db');

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 连接未释放时目录删不掉
  }
});

beforeEach(() => {
  clearMemoryMailbox();
  exec('DELETE FROM mail_outbox');
  config.mailTransport = 'memory';
});

describe('mail outbox', () => {
  it('同一 dedupeKey 只入队一次，只投递一封', async () => {
    const first = enqueueMail({
      to: 'a@example.com',
      subject: '测试',
      text: '正文',
      kind: 'job_done',
      dedupeKey: 'job_done:job-1',
    });
    const second = enqueueMail({
      to: 'a@example.com',
      subject: '测试',
      text: '正文',
      kind: 'job_done',
      dedupeKey: 'job_done:job-1',
    });

    expect(first).toBeTruthy();
    expect(second).toBeNull();

    const result = await processOutbox();
    expect(result.sent).toBe(1);
    expect(memoryMailbox()).toHaveLength(1);
    expect(outboxStats().queued).toBe(0);
  });

  it('SMTP 不可用时进入退避重试，恢复后补发', async () => {
    enqueueMail({ to: 'b@example.com', subject: '重试', text: '正文', kind: 'verification' });

    config.mailTransport = 'smtp';
    config.mailHost = '';
    const failed = await processOutbox();
    expect(failed.failed).toBe(1);

    const row = (await import('./db')).one<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM mail_outbox LIMIT 1',
    );
    expect(row?.status).toBe('queued');
    expect(row?.attempts).toBe(1);

    config.mailTransport = 'memory';
    exec("UPDATE mail_outbox SET next_attempt_at = '2000-01-01T00:00:00.000Z'");
    const retried = await processOutbox();
    expect(retried.sent).toBe(1);
    expect(memoryMailbox()[0].subject).toBe('重试');
  });

  it('超过最大次数后标记 failed', async () => {
    enqueueMail({ to: 'c@example.com', subject: '耗尽', text: '正文', kind: 'verification' });
    exec("UPDATE mail_outbox SET attempts = 4, next_attempt_at = '2000-01-01T00:00:00.000Z'");

    config.mailTransport = 'smtp';
    config.mailHost = '';
    await processOutbox();

    const row = (await import('./db')).one<{ status: string; attempts: number }>(
      'SELECT status, attempts FROM mail_outbox LIMIT 1',
    );
    expect(row?.attempts).toBe(5);
    expect(row?.status).toBe('failed');
  });
});
