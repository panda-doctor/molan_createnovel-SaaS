import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 保留期清理（#10）。
 * 重点不是"能删"，而是**只删该删的**：未读通知必须留着、dry-run 一行都不能删、
 * 单次删除受 batchLimit 限制。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-retention-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const db = await import('./db');
const retention = await import('./retention');

const USER = 'u-ret';
const BOOK = 'b-ret';

function iso(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
}

function seed(): void {
  for (const table of ['llm_calls', 'events', 'notifications', 'generation_logs', 'books', 'users']) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.exec(
    'INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    USER, 'ret@example.com', '保留期', 'x', 'studio', iso(0),
  );
  db.exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', 20, 5, 2000, ?, ?)`,
    BOOK, USER, '保留期样书', '都市校园·系统流', 'fanqie', '一个用于验证保留期的题材描述', '有代价的系统', iso(0), iso(0),
  );
}

function addLlmCall(id: string, daysAgo: number): void {
  db.exec(
    `INSERT INTO llm_calls (id, user_id, model, prompt_chars, completion_chars, latency_ms, ok, created_at)
     VALUES (?, ?, 'demo', 10, 10, 5, 1, ?)`,
    id, USER, iso(daysAgo),
  );
}

function addEvent(id: string, daysAgo: number): void {
  db.exec('INSERT INTO events (id, user_id, name, props, created_at) VALUES (?, ?, ?, ?, ?)',
    id, USER, 'test_event', '{}', iso(daysAgo));
}

function addNotification(id: string, daysAgo: number, read: boolean): void {
  db.exec(
    'INSERT INTO notifications (id, user_id, kind, title, body, read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, USER, 'job', '标题', '', read ? 1 : 0, iso(daysAgo),
  );
}

function addGenerationLog(id: string, daysAgo: number): void {
  db.exec(
    `INSERT INTO generation_logs (id, user_id, book_id, chapter_index, kind, day, job_id, status, created_at)
     VALUES (?, ?, ?, 1, 'new', '2026-01-01', 'j', 'done', ?)`,
    id, USER, BOOK, iso(daysAgo),
  );
}

const count = (table: string): number => db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n ?? 0;

beforeEach(seed);

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('配置', () => {
  it('默认值偏保守，未设置环境变量时生效', () => {
    const config = retention.retentionConfig({} as NodeJS.ProcessEnv);
    expect(config.llmCallDays).toBe(30);
    expect(config.eventDays).toBe(90);
    expect(config.notificationDays).toBe(30);
    expect(config.generationLogDays).toBe(90);
    expect(config.dryRun).toBe(false);
  });

  it('环境变量可覆盖，非法值回落默认', () => {
    const config = retention.retentionConfig({
      RETENTION_LLM_DAYS: '7', RETENTION_DRY_RUN: '1', RETENTION_EVENT_DAYS: 'abc',
    } as unknown as NodeJS.ProcessEnv);
    expect(config.llmCallDays).toBe(7);
    expect(config.eventDays).toBe(90);
    expect(config.dryRun).toBe(true);
  });
});

describe('清理行为', () => {
  it('只删超过保留期的行，新行不动', () => {
    addLlmCall('old', 40);
    addLlmCall('new', 1);
    addEvent('old', 100);
    addEvent('new', 10);
    addGenerationLog('old', 100);
    addGenerationLog('new', 10);

    retention.purgeExpired();

    expect(count('llm_calls')).toBe(1);
    expect(count('events')).toBe(1);
    expect(count('generation_logs')).toBe(1);
  });

  it('**未读通知必须保留**，只清已读的旧通知', () => {
    addNotification('read-old', 40, true);
    addNotification('unread-old', 40, false);
    addNotification('read-new', 1, true);

    retention.purgeExpired();

    const ids = db.many<{ id: string }>('SELECT id FROM notifications ORDER BY id').map((row) => row.id);
    expect(ids).toEqual(['read-new', 'unread-old']);
  });

  it('dry-run 只统计不删除', () => {
    addLlmCall('old1', 40);
    addLlmCall('old2', 40);
    const reports = retention.purgeExpired({ dryRun: true });

    expect(count('llm_calls')).toBe(2);
    const llm = reports.find((report) => report.table === 'llm_calls');
    expect(llm?.rows).toBe(2);
    expect(llm?.dryRun).toBe(true);
  });

  it('单次删除受 batchLimit 限制（下次维护周期继续清）', () => {
    for (let index = 0; index < 5; index += 1) addLlmCall(`old-${index}`, 40);

    retention.purgeExpired({ batchLimit: 2 });
    expect(count('llm_calls')).toBe(3);

    retention.purgeExpired({ batchLimit: 2 });
    expect(count('llm_calls')).toBe(1);
  });

  it('报告里带每张表的保留天数与截止时间，便于排查', () => {
    addLlmCall('old', 40);
    const reports = retention.purgeExpired();
    const llm = reports.find((report) => report.table === 'llm_calls');
    expect(llm?.days).toBe(30);
    expect(new Date(String(llm?.cutoff)).getTime()).toBeLessThan(Date.now());
  });

  it('没有可删数据时不报错，全部为 0', () => {
    const reports = retention.purgeExpired();
    expect(reports.every((report) => report.rows === 0)).toBe(true);
  });
});