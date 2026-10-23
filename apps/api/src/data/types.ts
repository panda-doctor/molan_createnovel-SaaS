/**
 * 数据访问抽象层（R1 第一步）。
 *
 * 为什么全部是 async：当前实现是 `node:sqlite`（同步 API），而生产目标是 Postgres
 * （`pg` 只有异步 API）。把接口先定义成 Promise，调用方一次性改成 await，
 * 后续替换实现时业务代码不需要再改。
 *
 * SQL 约定：调用方统一写 `?` 占位符；Postgres 实现负责按顺序改写成 `$1..$n`，
 * 避免上层感知方言差异。禁止在调用方拼 SQL 字符串。
 */
export interface DataStore {
  /** 方言标识，便于少数必须分支的场景（如分页语法）显式断言 */
  readonly dialect: 'sqlite' | 'postgres';
  one<T>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  many<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  exec(sql: string, ...params: unknown[]): Promise<void>;
}

/** 把 `?` 占位符按出现顺序改写为 Postgres 的 `$1..$n` */
export function toPostgresPlaceholders(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}
