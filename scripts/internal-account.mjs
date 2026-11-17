#!/usr/bin/env node
/**
 * 内部无限制账号运维脚本（不走 HTTP，避免提权入口）。
 *
 * 用法（在 novel-saas 根目录）：
 *   node scripts/internal-account.mjs grant  <email>
 *   node scripts/internal-account.mjs revoke <email>
 *   node scripts/internal-account.mjs show   <email>
 *   INTERNAL_NEW_PASSWORD=... node scripts/internal-account.mjs reset-password <email>
 *
 * grant 会把账号改成：account_kind=super、unlimited=1、plan=studio、status=active、
 * 试用/付费到期清空，并自增 session_epoch（旧的禁用会话立即失效）。
 * 超级账号保留 users 行以持有书籍，但不会进入 customer_users 视图（后台用户管理不可见）。
 * 不写密码、不写 Key；reset-password 从环境变量读取新密码。
 */
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync } from 'node:crypto';
import { resolve } from 'node:path';

const [action, emailArg] = process.argv.slice(2);
const email = String(emailArg ?? '').trim();

if (!['grant', 'revoke', 'show', 'reset-password'].includes(action ?? '') || !email) {
  console.error('用法：node scripts/internal-account.mjs <grant|revoke|show|reset-password> <email>');
  console.error('reset-password 通过环境变量 INTERNAL_NEW_PASSWORD 读取新密码（≥8 位，不落仓库）');
  process.exitCode = 2;
} else {
  const dbPath = process.env.DATABASE_PATH ?? resolve('.data/novel.db');
  const db = new DatabaseSync(dbPath);
  try {
    // 兼容尚未启动过新版 API 的库：脚本自己补列/视图，重复执行无副作用
    try {
      db.exec('ALTER TABLE users ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0');
    } catch {
      /* 列已存在 */
    }
    try {
      db.exec("ALTER TABLE users ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'customer'");
    } catch {
      /* 列已存在 */
    }
    db.exec(`
CREATE VIEW IF NOT EXISTS customer_users AS
SELECT id, email, name, plan, status, phone, trial_ends_at,
       plan_expires_at, unlimited, created_at
  FROM users
 WHERE account_kind = 'customer';
`);

    const user = db
      .prepare('SELECT id, email, plan, status, unlimited, account_kind FROM users WHERE lower(email) = lower(?)')
      .get(email);
    if (!user) {
      console.error(`未找到账号：${email}（请先在该环境注册，再执行 grant）`);
      process.exitCode = 1;
    } else if (action === 'show') {
      const admin = db
        .prepare('SELECT id, email, name, role, status FROM admin_users WHERE lower(email) = lower(?)')
        .get(email) ?? null;
      const visible = db
        .prepare('SELECT COUNT(*) AS n FROM customer_users WHERE id = ?')
        .get(user.id)?.n ?? 0;
      console.log('C 端 users 行：');
      console.log(user);
      console.log('同名 admin_users 行：');
      console.log(admin ?? '（无）');
      console.log(`是否出现在后台用户管理：${visible ? '是' : '否'}`);
    } else if (action === 'grant') {
      db.prepare(
        `UPDATE users
            SET account_kind = 'super',
                unlimited = 1,
                plan = 'studio',
                status = 'active',
                trial_ends_at = NULL,
                plan_expires_at = NULL,
                session_epoch = session_epoch + 1
          WHERE id = ?`,
      ).run(user.id);
      const next = db
        .prepare('SELECT email, account_kind, plan, status, unlimited, trial_ends_at, plan_expires_at FROM users WHERE id = ?')
        .get(user.id);
      console.log('已设为超级账号（后台用户管理不可见）：');
      console.log(next);
    } else if (action === 'reset-password') {
      const password = process.env.INTERNAL_NEW_PASSWORD ?? '';
      if (password.length < 8) {
        console.error('INTERNAL_NEW_PASSWORD 至少 8 位');
        process.exitCode = 2;
      } else {
        const salt = randomBytes(16);
        const derived = scryptSync(password, salt, 64);
        const passwordHash = `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
        db.prepare(
          'UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1 WHERE id = ?',
        ).run(passwordHash, user.id);
        console.log(`已重置密码（不打印明文）：${user.email}`);
      }
    } else {
      db.prepare("UPDATE users SET account_kind = 'customer', unlimited = 0 WHERE id = ?").run(user.id);
      const next = db
        .prepare('SELECT email, account_kind, plan, status, unlimited FROM users WHERE id = ?')
        .get(user.id);
      console.log('已撤销超级账号标志（plan/status 保持不变）：');
      console.log(next);
    }
  } finally {
    db.close();
  }
}
