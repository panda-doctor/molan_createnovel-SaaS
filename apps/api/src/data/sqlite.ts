import type { DatabaseSync } from 'node:sqlite';
import type { DataStore } from './types';

/**
 * SQLite 实现：把同步的 node:sqlite 包成 Promise 接口。
 * 内部仍是同步执行，因此不会引入额外并发，只是让调用方写法与 Postgres 一致。
 */
export function createSqliteStore(database: DatabaseSync): DataStore {
  return {
    dialect: 'sqlite',

    async one<T>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      return database.prepare(sql).get(...(params as never[])) as T | undefined;
    },

    async many<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      return database.prepare(sql).all(...(params as never[])) as T[];
    },

    async exec(sql: string, ...params: unknown[]): Promise<void> {
      database.prepare(sql).run(...(params as never[]));
    },
  };
}
