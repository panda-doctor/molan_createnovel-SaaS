/**
 * 审核日志清理：`moderation_logs` 只存文本哈希与分类，不存原文。
 * 合规要求留存不少于 6 个月，因此默认保留 180 天；更早的记录按天清理。
 *
 * 用法：
 *   node scripts/compliance-purge.mjs                 # 干跑，只统计将被删除的条数
 *   node scripts/compliance-purge.mjs --apply         # 实际删除
 *   node scripts/compliance-purge.mjs --days 365      # 调整保留天数（不得低于 180）
 *   node scripts/compliance-purge.mjs --db .data/novel.db
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);

function argValue(flag, fallback) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : fallback;
}

const dbPath = resolve(argValue('--db', process.env.DATABASE_PATH ?? '.data/novel.db'));
const days = Number(argValue('--days', '180'));
const apply = argv.includes('--apply');

if (!Number.isFinite(days) || days < 180) {
  console.error('保留天数不得低于 180 天（合规要求至少 6 个月）');
  process.exit(2);
}
if (!existsSync(dbPath)) {
  console.error(`库文件不存在：${dbPath}`);
  process.exit(2);
}

const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
const db = new DatabaseSync(dbPath);

try {
  const row = db.prepare('SELECT COUNT(*) AS n FROM moderation_logs WHERE created_at < ?').get(cutoff);
  const candidates = Number(row?.n ?? 0);
  if (!apply) {
    console.log(`干跑：${cutoff} 之前有 ${candidates} 条审核日志待清理（加 --apply 执行）。`);
    process.exit(0);
  }
  const result = db.prepare('DELETE FROM moderation_logs WHERE created_at < ?').run(cutoff);
  console.log(`已清理 ${Number(result.changes)} 条审核日志（保留 ${days} 天，截止 ${cutoff}）。`);
} finally {
  db.close();
}

process.exit(0);
