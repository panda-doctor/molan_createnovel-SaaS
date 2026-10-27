import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * 卷级长程记忆（P2a）。
 * 重点：跨卷注入的上限、空数据的降级、重复压缩不重复花钱、失败不抛出。
 */

const tempDir = mkdtempSync(join(tmpdir(), 'molan-volume-memory-'));
process.env.DATABASE_PATH = join(tempDir, 'novel.db');
process.env.NODE_ENV = 'test';

const db = await import('./db');
const mem = await import('./volume-memory');

const USER_ID = 'u-p2a';
const BOOK_ID = 'b-p2a';

function seedBook(): void {
  db.exec('DELETE FROM events');
  db.exec('DELETE FROM volume_summaries');
  db.exec('DELETE FROM chapters');
  db.exec('DELETE FROM books');
  db.exec('DELETE FROM users');
  db.exec(
    'INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    USER_ID, 'p2a@example.com', '长程记忆', 'x', 'studio', new Date().toISOString(),
  );
  db.exec(
    `INSERT INTO books (id, user_id, title, genre, platform, topic, core_setting, status,
      total_chapters, volume_size, words_per_chapter, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', 40, 5, 2000, ?, ?)`,
    BOOK_ID, USER_ID, '长程记忆样书', '都市校园·系统流', 'fanqie', '一个用于测试卷级记忆的题材描述', '有代价的系统',
    new Date().toISOString(), new Date().toISOString(),
  );
}

function addChapter(volumeIndex: number, chapterIndex: number, summary: string): void {
  db.exec(
    `INSERT INTO chapters (id, book_id, volume_index, chapter_index, title, content, word_count, summary, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'generated', ?, ?)`,
    `c-${chapterIndex}`, BOOK_ID, volumeIndex, chapterIndex, `第${chapterIndex}章`, '正文', 2000, summary,
    new Date().toISOString(), new Date().toISOString(),
  );
}

beforeEach(() => {
  seedBook();
});

afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* Windows 偶发占用 */
  }
});

describe('注入文本', () => {
  it('没有任何卷概要时返回空串（提示词因此不产生该段）', () => {
    expect(mem.volumeSummariesText(BOOK_ID)).toBe('');
  });

  it('有概要时按卷序输出，并带上卷号', () => {
    mem.listVolumeSummaries(BOOK_ID);
    for (const [volumeIndex, summary] of [[1, '第一卷概要'], [2, '第二卷概要']] as const) {
      db.exec(
        'INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        `v-${volumeIndex}`, BOOK_ID, volumeIndex, summary, 'compressed', summary.length, new Date().toISOString(),
      );
    }
    const text = mem.volumeSummariesText(BOOK_ID);
    expect(text).toContain('第1卷：第一卷概要');
    expect(text).toContain('第2卷：第二卷概要');
    expect(text.indexOf('第1卷')).toBeLessThan(text.indexOf('第2卷'));
  });

  it('只带最近 5 卷，避免 20 卷的书把提示词撑爆', () => {
    for (let index = 1; index <= 8; index += 1) {
      db.exec(
        'INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        `v-${index}`, BOOK_ID, index, `第${index}卷概要`, 'compressed', 10, new Date().toISOString(),
      );
    }
    const text = mem.volumeSummariesText(BOOK_ID);
    expect(text).not.toContain('第1卷：');
    expect(text).not.toContain('第2卷：');
    expect(text).not.toContain('第3卷：');
    expect(text).toContain('第4卷：');
    expect(text).toContain('第8卷：');
    expect(text.split('\n')).toHaveLength(mem.MAX_VOLUME_SUMMARIES);
  });

  it('总字数超上限时截断，不会无限增长', () => {
    for (let index = 1; index <= 5; index += 1) {
      db.exec(
        'INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        `v-${index}`, BOOK_ID, index, 'x'.repeat(600), 'compressed', 600, new Date().toISOString(),
      );
    }
    const text = mem.volumeSummariesText(BOOK_ID);
    expect(text.length).toBeLessThanOrEqual(mem.MAX_VOLUME_SUMMARY_CHARS);
  });
});

describe('卷概要生成', () => {
  it('一卷写完后压缩出概要并落库（演示模式走确定性 mock）', async () => {
    for (let index = 1; index <= 3; index += 1) {
      addChapter(1, index, `第${index}章：陈默拆穿了收费套路。他拿到了关键账本。`);
    }
    const written = await mem.compressVolume(USER_ID, BOOK_ID, '长程记忆样书', 1);
    expect(written).toBe(true);

    const rows = mem.listVolumeSummaries(BOOK_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0].volume_index).toBe(1);
    expect(rows[0].summary).toContain('第1卷概要');
    expect(rows[0].summary.length).toBeLessThanOrEqual(400);
    expect(rows[0].source).toBe('mock');

    // 注入文本立刻可用
    expect(mem.volumeSummariesText(BOOK_ID)).toContain('第1卷概要');
  });

  it('同一卷不重复压缩（不重复花模型钱）', async () => {
    addChapter(1, 1, '第1章：开局。');
    expect(await mem.compressVolume(USER_ID, BOOK_ID, '长程记忆样书', 1)).toBe(true);
    expect(await mem.compressVolume(USER_ID, BOOK_ID, '长程记忆样书', 1)).toBe(false);
    expect(mem.listVolumeSummaries(BOOK_ID)).toHaveLength(1);
  });

  it('该卷没有任何章节时不写记录（不产生空概要）', async () => {
    expect(await mem.compressVolume(USER_ID, BOOK_ID, '长程记忆样书', 3)).toBe(false);
    expect(mem.listVolumeSummaries(BOOK_ID)).toHaveLength(0);
  });

  it('写入成功会记事件，便于追溯与统计', async () => {
    addChapter(2, 6, '第6章：新的阻力出现。');
    await mem.compressVolume(USER_ID, BOOK_ID, '长程记忆样书', 2);
    const row = db.one<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE name = 'volume_summary_ready'");
    expect(row?.n).toBe(1);
  });
});