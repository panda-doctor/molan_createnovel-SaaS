#!/usr/bin/env node
/**
 * 校验 SQLite 书稿库或备份文件的完整性。
 *
 * 用法：
 *   npm run db:verify                                   # 校验当前运行库
 *   npm run db:verify -- .data/backups/novel-xxx.db     # 校验某份备份
 *
 * 退出码 1 表示：文件不存在、不是 SQLite、integrity_check 失败，或表结构缺失。
 */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const target = process.argv[2];
const file = resolve(target ?? process.env.DATABASE_PATH ?? '.data/novel.db');

if (!existsSync(file)) {
  console.error(`找不到数据库文件：${file}`);
  process.exit(1);
}

// 加密备份不能直接打开：给出可执行的替代命令，而不是"无法打开数据库"这种误导性报错
if (file.endsWith('.enc')) {
  console.error(`这是加密备份，请改用：npm run db:backup -- --verify "${file}"`);
  process.exit(1);
}

let db;
try {
  db = new DatabaseSync(file, { readOnly: true });
} catch (error) {
  console.error(`无法打开数据库（可能不是 SQLite 文件）：${error.message}`);
  process.exit(1);
}

/**
 * 期望表清单。必须与 apps/api/src/db.ts 里的 CREATE TABLE 完全一致——
 * db-tables.test.ts 会解析两个文件做断言，漏改任何一处都会让测试变红。
 */
const TABLES = [
  'users', 'api_keys', 'books', 'volumes', 'chapters', 'chapter_versions',
  'jobs', 'notifications', 'llm_calls', 'prompt_segments', 'volume_summaries',
  'character_states', 'prompt_eval_runs', 'events', 'feedback', 'orders',
  'billing_events', 'mail_outbox', 'moderation_logs', 'leads', 'generation_logs',
  'quota_grants', 'auth_tokens', 'admin_users', 'admin_audit_logs',
  'commercial_reviews', 'submission_records', 'profile_change_logs',
];

const integrity = db.prepare('PRAGMA integrity_check').get();
const integrityValue = integrity?.integrity_check ?? 'unknown';

const rows = TABLES.map((table) => {
  try {
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    return { table, count: n };
  } catch {
    return { table, count: '缺失' };
  }
});

const sizeMb = (statSync(file).size / 1024 / 1024).toFixed(2);
console.log(`文件：${file}`);
console.log(`大小：${sizeMb} MB`);
console.log(`完整性：${integrityValue}`);
for (const row of rows) {
  console.log(`  ${row.table.padEnd(18)} ${row.count}`);
}

const missing = rows.filter((row) => row.count === '缺失');
db.close();

if (integrityValue !== 'ok' || missing.length > 0) {
  if (missing.length > 0) {
    console.error(`\n缺少表：${missing.map((row) => row.table).join(', ')}`);
    console.error('旧备份缺少新表属正常；当前运行库缺表说明迁移未完成。');
  }
  process.exit(1);
}

console.log('\n校验通过');
