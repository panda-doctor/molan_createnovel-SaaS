/**
 * SQLite 书稿库备份 / 恢复（R2 配套）。
 *
 * 备份使用 `VACUUM INTO`：SQLite 官方推荐的在线一致快照方式，
 * 服务运行中也能拿到完整副本，不需要停机，也不会拷到写了一半的 WAL。
 *
 * 用法：
 *   node scripts/db-backup.mjs                      # 备份到 .data/backups/，默认保留 14 份
 *   node scripts/db-backup.mjs --keep 30            # 保留最近 30 份
 *   node scripts/db-backup.mjs --db .data/novel.db  # 指定库路径
 *   node scripts/db-backup.mjs --list               # 列出已有备份
 *   node scripts/db-backup.mjs --restore .data/backups/novel-2026-10-23T09-00-00.db
 *                                                   # 恢复前会先把当前库另存为 .bak
 */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const argv = process.argv.slice(2);

function argValue(flag, fallback) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : fallback;
}

const dbPath = resolve(argValue('--db', '.data/novel.db'));
const outDir = resolve(argValue('--out', join(dirname(dbPath), 'backups')));
const keep = Number(argValue('--keep', '14'));
const restoreTarget = argValue('--restore', undefined);

function listBackups() {
  if (!existsSync(outDir)) return [];
  return readdirSync(outDir)
    .filter((name) => name.startsWith('novel-') && name.endsWith('.db'))
    .sort();
}

if (argv.includes('--list')) {
  const files = listBackups();
  if (files.length === 0) {
    console.log(`暂无备份（${outDir}）`);
  } else {
    for (const name of files) {
      const size = (statSync(join(outDir, name)).size / 1024).toFixed(1);
      console.log(`${name}  ${size} KB`);
    }
  }
  process.exit(0);
}

if (restoreTarget) {
  const source = resolve(restoreTarget);
  if (!existsSync(source)) {
    console.error(`备份文件不存在：${source}`);
    process.exit(1);
  }
  if (!existsSync(dbPath)) {
    console.error(`目标库不存在：${dbPath}（确认 --db 参数是否正确）`);
    process.exit(1);
  }
  const safeguard = `${dbPath}.before-restore-${Date.now()}.bak`;
  copyFileSync(dbPath, safeguard);
  copyFileSync(source, dbPath);
  // WAL/SHM 属于旧库状态，恢复后必须清掉，否则会与主库文件不一致
  for (const suffix of ['-wal', '-shm']) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }
  console.log(`已恢复：${basename(source)} → ${dbPath}`);
  console.log(`恢复前的旧库已另存：${basename(safeguard)}`);
  console.log('提示：请重启 API 进程，让连接重新打开主库。');
  process.exit(0);
}

if (!existsSync(dbPath)) {
  console.error(`库文件不存在：${dbPath}（先运行 npm run seed 或启动一次 API）`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = join(outDir, `novel-${stamp}.db`);

const db = new DatabaseSync(dbPath);
try {
  // 目标文件路径要按 SQL 字符串转义，Windows 反斜杠由单引号包裹即可
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

const size = (statSync(target).size / 1024).toFixed(1);
console.log(`备份完成：${target}（${size} KB）`);

const files = listBackups();
const removed = files.slice(0, Math.max(0, files.length - keep));
for (const name of removed) {
  rmSync(join(outDir, name), { force: true });
}
if (removed.length > 0) console.log(`已清理 ${removed.length} 份超出保留策略的旧备份（keep=${keep}）`);
