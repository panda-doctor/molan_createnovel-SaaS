/**
 * SQLite 书稿库备份 / 恢复（加密）。
 *
 * 为什么从 .mjs 改成 .ts + tsx：需要复用 `apps/api/src/crypto.ts` 的 AES-256-GCM 信封加密
 * （与用户 API Key 同格式 iv.tag.data）。在脚本里再写一份加密逻辑属于安全债。
 *
 * 备份流程：`VACUUM INTO` 在线快照 → **先 PRAGMA integrity_check 校验明文** → 用 MASTER_KEY
 * 加密 → 删除临时明文 → 按份数清理旧备份。
 *
 * 用法：
 *   npm run db:backup                          # 备份到 .data/backups/，默认保留 14 份
 *   npm run db:backup -- --keep 30             # 保留最近 30 份
 *   npm run db:backup -- --list                # 列出已有备份
 *   npm run db:backup -- --verify <file>       # 校验备份（支持 .enc 与旧 .db）
 *   npm run db:restore -- <file>               # 恢复（恢复前把当前库另存 .bak）
 *
 * 兼容性：旧的明文 `novel-*.db` 仍可 restore / verify；新备份一律 `.db.enc`。
 *
 * ⚠️ MASTER_KEY 丢失 = 备份不可恢复（AES-GCM 认证失败）。请把 MASTER_KEY 与备份分开保管。
 */
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { config } from '../apps/api/src/config';
import { decryptSecret, encryptSecret } from '../apps/api/src/crypto';

const argv = process.argv.slice(2);

function argValue(flag: string, fallback: string | undefined): string | undefined {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : fallback;
}

const dbPath = resolve(argValue('--db', '.data/novel.db')!);
const outDir = resolve(argValue('--out', join(dirname(dbPath), 'backups'))!);
const keep = Number(argValue('--keep', '14'));
const restoreTarget = argValue('--restore', undefined);
const verifyTarget = argValue('--verify', undefined);

const isEncrypted = (file: string): boolean => file.endsWith('.enc');

function listBackups(): string[] {
  if (!existsSync(outDir)) return [];
  return readdirSync(outDir)
    .filter((name) => name.startsWith('novel-') && (name.endsWith('.db.enc') || name.endsWith('.db')))
    .sort();
}

/** 解密到临时文件并返回路径；调用方负责清理。 */
function decryptToTemp(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'molan-restore-'));
  const target = join(dir, 'restored.db');
  let payload: string;
  try {
    payload = readFileSync(source, 'utf8');
  } catch (error) {
    throw new Error(`读取备份失败：${(error as Error).message}`);
  }
  let decoded: Buffer;
  try {
    decoded = Buffer.from(decryptSecret(payload), 'base64');
  } catch {
    throw new Error(
      '解密失败：MASTER_KEY 与备份不匹配（或备份文件已损坏）。'
      + 'AES-GCM 会校验完整性，密钥不对时不会返回任何明文。',
    );
  }
  writeFileSync(target, decoded);
  return target;
}

/** 对数据库文件做完整性检查，返回是否通过。 */
function integrityOf(file: string): { ok: boolean; detail: string } {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    return { ok: row?.integrity_check === 'ok', detail: row?.integrity_check ?? 'unknown' };
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  } finally {
    db.close();
  }
}

if (argv.includes('--list')) {
  const files = listBackups();
  if (files.length === 0) {
    console.log(`暂无备份（${outDir}）`);
  } else {
    for (const name of files) {
      const size = (statSync(join(outDir, name)).size / 1024).toFixed(1);
      console.log(`${name}  ${size} KB${isEncrypted(name) ? '  [加密]' : '  [明文·旧格式]'}`);
    }
  }
  process.exit(0);
}

if (verifyTarget) {
  const source = resolve(verifyTarget);
  if (!existsSync(source)) {
    console.error(`备份文件不存在：${source}`);
    process.exit(1);
  }
  let temp: string | null = null;
  try {
    const target = isEncrypted(source) ? (temp = decryptToTemp(source)) : source;
    const integrity = integrityOf(target);
    console.log(`文件：${source}`);
    console.log(`加密：${isEncrypted(source) ? '是' : '否（旧格式）'}`);
    console.log(`完整性：${integrity.detail}`);
    process.exit(integrity.ok ? 0 : 1);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  } finally {
    if (temp) rmSync(dirname(temp), { recursive: true, force: true });
  }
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

  let temp: string | null = null;
  try {
    const candidate = isEncrypted(source) ? (temp = decryptToTemp(source)) : source;
    const integrity = integrityOf(candidate);
    if (!integrity.ok) {
      // 关键：损坏或解错密的备份绝不能覆盖现有库
      console.error(`备份完整性检查未通过（${integrity.detail}），已中止恢复，现有库未被改动。`);
      process.exit(1);
    }
    const safeguard = `${dbPath}.before-restore-${Date.now()}.bak`;
    copyFileSync(dbPath, safeguard);
    copyFileSync(candidate, dbPath);
    // WAL/SHM 属于旧库状态，恢复后必须清掉，否则会与主库文件不一致
    for (const suffix of ['-wal', '-shm']) rmSync(`${dbPath}${suffix}`, { force: true });
    console.log(`已恢复：${basename(source)} → ${dbPath}`);
    console.log(`恢复前的旧库已另存：${basename(safeguard)}`);
    console.log('提示：请重启 API 进程，让连接重新打开主库。');
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  } finally {
    if (temp) rmSync(dirname(temp), { recursive: true, force: true });
  }
  process.exit(0);
}

if (!existsSync(dbPath)) {
  console.error(`库文件不存在：${dbPath}（先运行 npm run seed 或启动一次 API）`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const plaintextTarget = join(outDir, `novel-${stamp}.db`);
const encryptedTarget = `${plaintextTarget}.enc`;

const db = new DatabaseSync(dbPath);
try {
  // 目标路径按 SQL 字符串转义，Windows 反斜杠由单引号包裹即可
  db.exec(`VACUUM INTO '${plaintextTarget.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

try {
  // 先校验明文快照，再加密——加密后出问题就查不出来了
  const integrity = integrityOf(plaintextTarget);
  if (!integrity.ok) {
    console.error(`快照完整性检查未通过（${integrity.detail}），已删除本次产物。`);
    rmSync(plaintextTarget, { force: true });
    process.exit(1);
  }

  const raw = readFileSync(plaintextTarget);
  const rawMb = raw.length / 1024 / 1024;
  if (rawMb > 64) {
    console.warn(`提示：库体积 ${rawMb.toFixed(1)} MB，加密过程会在内存里做 base64，峰值内存约为库的 3 倍。`);
  }
  writeFileSync(encryptedTarget, encryptSecret(raw.toString('base64')), 'utf8');
  rmSync(plaintextTarget, { force: true });

  if (!process.env.MASTER_KEY) {
    console.warn('⚠️ 未设置 MASTER_KEY：正在用内置默认密钥加密，强度有限。生产环境务必注入 MASTER_KEY 并单独保管。');
  }
  console.log(`备份完成：${basename(encryptedTarget)}（${(statSync(encryptedTarget).size / 1024).toFixed(1)} KB，已加密）`);
} catch (error) {
  console.error(`加密失败：${(error as Error).message}`);
  rmSync(plaintextTarget, { force: true });
  process.exit(1);
}

const files = listBackups();
const removed = files.slice(0, Math.max(0, files.length - keep));
for (const name of removed) rmSync(join(outDir, name), { force: true });
if (removed.length > 0) console.log(`已清理 ${removed.length} 份超出保留策略的旧备份（keep=${keep}）`);