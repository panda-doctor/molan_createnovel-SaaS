import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createSqliteStore } from './sqlite';
import { toPostgresPlaceholders } from './types';

function memoryStore() {
  const database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER NOT NULL, note TEXT)');
  return { database, store: createSqliteStore(database) };
}

describe('createSqliteStore', () => {
  it('exec 写入后 one 能按参数读回', async () => {
    const { store } = memoryStore();
    await store.exec('INSERT INTO t (id, n, note) VALUES (?, ?, ?)', 'a', 1, '第一行');
    const row = await store.one<{ id: string; n: number; note: string }>('SELECT * FROM t WHERE id = ?', 'a');
    expect(row).toEqual({ id: 'a', n: 1, note: '第一行' });
  });

  it('one 查不到时返回 undefined 而不是抛错', async () => {
    const { store } = memoryStore();
    expect(await store.one('SELECT * FROM t WHERE id = ?', 'missing')).toBeUndefined();
  });

  it('many 返回全部命中行', async () => {
    const { store } = memoryStore();
    await store.exec('INSERT INTO t (id, n) VALUES (?, ?)', 'a', 1);
    await store.exec('INSERT INTO t (id, n) VALUES (?, ?)', 'b', 2);
    const rows = await store.many<{ id: string }>('SELECT id FROM t ORDER BY n DESC');
    expect(rows.map((row) => row.id)).toEqual(['b', 'a']);
  });

  it('约束冲突会以异常形式抛出，交给上层统一错误处理', async () => {
    const { store } = memoryStore();
    await store.exec('INSERT INTO t (id, n) VALUES (?, ?)', 'dup', 1);
    await expect(store.exec('INSERT INTO t (id, n) VALUES (?, ?)', 'dup', 2)).rejects.toThrow();
  });

  it('方言标识为 sqlite', () => {
    const { store } = memoryStore();
    expect(store.dialect).toBe('sqlite');
  });
});

describe('toPostgresPlaceholders', () => {
  it('按出现顺序改写为 $1..$n', () => {
    expect(toPostgresPlaceholders('SELECT * FROM t WHERE a = ? AND b = ?')).toBe(
      'SELECT * FROM t WHERE a = $1 AND b = $2',
    );
  });

  it('没有占位符时原样返回', () => {
    expect(toPostgresPlaceholders('SELECT 1')).toBe('SELECT 1');
  });
});
