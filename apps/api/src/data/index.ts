import { db } from '../db';
import { createSqliteStore } from './sqlite';

export type { DataStore } from './types';
export { toPostgresPlaceholders } from './types';

/**
 * 全局数据访问入口。
 *
 * 迁移进度见 docs/postgres-migration.md：路由逐模块从 `db.ts` 的同步函数
 * 切到这里的 async 接口，未迁移模块继续使用 `one/many/exec`，两种写法可共存。
 */
export const store = createSqliteStore(db);
