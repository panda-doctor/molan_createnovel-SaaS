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
  db.exec('DELETE FROM character_states');
  db.exec('DELETE FROM volume_summaries');
  db.exec('DELETE FROM volumes');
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

describe('上一卷交接包', () => {
  function seedPreviousVolume(cliffhanger: string): void {
    db.exec(
      `INSERT INTO volumes (id, book_id, volume_index, title, theme, cliffhanger, chapter_plan, status, blueprint_source)
       VALUES ('v1', ?, 1, '第一卷 收租', '主题', ?, '{}', 'planned', 'llm')`,
      BOOK_ID, cliffhanger,
    );
    addChapter(1, 4, '第4章：陈天拿到令牌，发现背面刻着封印坐标。');
    addChapter(1, 5, '第5章：门外传来敲门声，陈天握紧令牌。');
  }

  it('第1卷没有上一卷交接', () => {
    expect(mem.previousVolumeHandoff(BOOK_ID, 1)).toBe('');
  });

  it('无卷摘要时用卷末悬念 + 末章摘要兜底', () => {
    seedPreviousVolume('令牌背面刻着“封印下面还有人敲门”。');
    const text = mem.previousVolumeHandoff(BOOK_ID, 2);
    expect(text).toContain('卷末悬念');
    expect(text).toContain('封印下面还有人敲门');
    expect(text).toContain('第4章');
    expect(text).toContain('第5章');
    expect(text).toContain('硬性承接');
  });

  it('有卷摘要时优先注入摘要与人物状态', () => {
    seedPreviousVolume('旧悬念');
    db.exec(
      'INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      'vs1', BOOK_ID, 1, '本卷完成收租线，未回收：令牌坐标。', 'compressed', 20, new Date().toISOString(),
    );
    db.exec(
      'INSERT INTO character_states (id, book_id, character_id, volume_index, state_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      'st1', BOOK_ID, 'C01', 1, JSON.stringify({
        id: 'C01', name: '陈天', status: '持有临时令牌', knows: '封印坐标', relations: '与夏如烟合租', goals: '查封印',
      }), new Date().toISOString(),
    );
    const text = mem.previousVolumeHandoff(BOOK_ID, 2);
    expect(text).toContain('本卷完成收租线');
    expect(text).toContain('持有临时令牌');
    expect(text).toContain('旧悬念'); // 仍保留卷末悬念
  });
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

describe('人物状态（P2b：卷概要的结构化副产物）', () => {
  function writeState(characterId: string, volumeIndex: number, state: Record<string, unknown>): void {
    db.exec(
      'INSERT INTO character_states (id, book_id, character_id, volume_index, state_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      `${characterId}-v${volumeIndex}`, BOOK_ID, characterId, volumeIndex, JSON.stringify(state), new Date().toISOString(),
    );
  }

  it('没有状态记录时注入文本为空串（提示词不产生该段）', () => {
    expect(mem.characterStatesText(BOOK_ID)).toBe('');
  });

  it('首卷输出全部字段；与上一卷相同的字段不再重复注入（只注入差异）', () => {
    writeState('C01', 1, {
      id: 'C01', name: '陈默', status: '在校内被盯上', knows: '知道账本存在', relations: '与温柚互信', goals: '查上游',
    });
    const first = mem.characterStatesText(BOOK_ID);
    expect(first).toContain('陈默（');
    expect(first).toContain('当前处境：在校内被盯上');
    expect(first).toContain('已知信息：知道账本存在');

    // 第二卷只改了 relations，其余三个字段与上一卷相同
    writeState('C01', 2, {
      id: 'C01', name: '陈默', status: '在校内被盯上', knows: '知道账本存在', relations: '与温柚决裂', goals: '查上游',
    });
    const second = mem.characterStatesText(BOOK_ID);
    expect(second).toContain('关系：与温柚决裂');
    expect(second).not.toContain('当前处境');
    expect(second).not.toContain('已知信息');
    expect(second).not.toContain('目标与阻力');
  });

  it('与上一卷完全相同的角色整条不注入（省预算）', () => {
    const same = { id: 'C02', name: '温柚', status: '旁观', knows: '无', relations: '同班', goals: '考试' };
    writeState('C02', 1, same);
    writeState('C02', 2, same);
    expect(mem.characterStatesText(BOOK_ID)).toBe('');
  });

  it('总字数超上限时截断', () => {
    for (let index = 1; index <= 6; index += 1) {
      writeState(`C1${index}`, 1, {
        id: `C1${index}`, name: `角色${index}`, status: 'x'.repeat(200), knows: 'y'.repeat(200),
        relations: 'z'.repeat(200), goals: 'w'.repeat(200),
      });
    }
    expect(mem.characterStatesText(BOOK_ID).length).toBeLessThanOrEqual(mem.MAX_CHARACTER_STATE_CHARS);
  });

  it('压缩卷概要时一并落库人物状态（同一次模型调用，零额外成本）', async () => {
    db.exec(
      'UPDATE books SET canon_json = ? WHERE id = ?',
      JSON.stringify({ protagonist_team: [{ id: 'C01', name: '陈默' }, { id: 'C02', name: '温柚' }] }),
      BOOK_ID,
    );
    addChapter(1, 1, '第1章：陈默拆穿了收费套路。');
    addChapter(1, 2, '第2章：温柚拿到名单。');

    expect(await mem.compressVolume(USER_ID, BOOK_ID, '长程记忆样书', 1)).toBe(true);

    const states = mem.listCharacterStates(BOOK_ID);
    expect(states).toHaveLength(2);
    expect(states.map((row) => row.character_id).sort()).toEqual(['C01', 'C02']);
    expect(states[0].volume_index).toBe(1);
    // 概要与人状态同时可用
    expect(mem.volumeSummariesText(BOOK_ID)).toContain('第1卷概要');
    expect(mem.characterStatesText(BOOK_ID)).toContain('陈默（');
  });
});

describe('当前卷过滤（R7 防泄底）', () => {
  function writeSummary(volumeIndex: number, summary: string): void {
    db.exec(
      `INSERT INTO volume_summaries (id, book_id, volume_index, summary, source, chars, created_at)
       VALUES (?, ?, ?, ?, 'ai', ?, ?)`,
      `vs-${volumeIndex}`, BOOK_ID, volumeIndex, summary, summary.length, new Date().toISOString(),
    );
  }

  function writeState(characterId: string, volumeIndex: number, state: Record<string, unknown>): void {
    db.exec(
      'INSERT INTO character_states (id, book_id, character_id, volume_index, state_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      `${characterId}-v${volumeIndex}`, BOOK_ID, characterId, volumeIndex, JSON.stringify(state), new Date().toISOString(),
    );
  }

  it('重生成第 1 卷章节时，第 1 卷概要与人物状态都不注入', () => {
    writeSummary(1, '第1卷：主角揭穿账本，反派浮出水面');
    writeState('C01', 1, {
      id: 'C01', name: '陈默', status: '被追杀', knows: '账本真相', relations: '孤身', goals: '活下去',
    });

    // 当前卷=1：本卷概要与"本卷结局状态"都必须被过滤掉
    expect(mem.volumeSummariesText(BOOK_ID, 1)).toBe('');
    expect(mem.characterStatesText(BOOK_ID, 1)).toBe('');
  });

  it('生成第 2 卷时注入第 1 卷，但不注入第 2 卷自身', () => {
    writeSummary(1, '第1卷：主角揭穿账本');
    writeSummary(2, '第2卷：反派反扑，主角假死');
    writeState('C01', 1, {
      id: 'C01', name: '陈默', status: '在校', knows: '账本', relations: '同盟', goals: '查账',
    });
    writeState('C01', 2, {
      id: 'C01', name: '陈默', status: '假死', knows: '幕后主使', relations: '决裂', goals: '复仇',
    });

    const summaries = mem.volumeSummariesText(BOOK_ID, 2);
    expect(summaries).toContain('第1卷');
    expect(summaries).not.toContain('第2卷');

    const states = mem.characterStatesText(BOOK_ID, 2);
    expect(states).toContain('在校');
    expect(states).not.toContain('假死');
  });
});