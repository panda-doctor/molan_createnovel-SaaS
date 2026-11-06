/**
 * 首个管理员种子（幂等）。
 *
 * 用法：
 *   ADMIN_EMAIL=ops@molan.app ADMIN_PASSWORD='至少8位' ADMIN_NAME=运营小明 \
 *   ADMIN_ROLE=ops npm run seed:admin
 *
 * 已存在同一邮箱时**不改动**（避免误把生产密码重置）；确实要重置时加 --force。
 * 角色默认 super_admin（首个人必然是超管，否则没人能建第二个管理员）。
 */
import { hashPassword } from '../crypto';
import { exec, now, one, uid } from '../db';
import { ADMIN_ROLES, isAdminRole, ROLE_LABELS } from './permissions';

function main(): void {
  const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? '';
  const name = (process.env.ADMIN_NAME ?? '').trim() || '管理员';
  const role = (process.env.ADMIN_ROLE ?? 'super_admin').trim();
  const force = process.argv.includes('--force');

  if (!email || !email.includes('@')) {
    console.error('缺少 ADMIN_EMAIL（示例：ADMIN_EMAIL=ops@molan.app）');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('ADMIN_PASSWORD 至少 8 位');
    process.exit(1);
  }
  if (!isAdminRole(role)) {
    console.error(`ADMIN_ROLE 必须是 ${ADMIN_ROLES.join(' / ')} 之一，当前：${role}`);
    process.exit(1);
  }

  const existing = one<{ id: string; role: string; status: string }>(
    'SELECT id, role, status FROM admin_users WHERE email = ?', email,
  );

  if (existing) {
    if (!force) {
      console.log(`已存在管理员：${email}（角色 ${ROLE_LABELS[existing.role as never] ?? existing.role}，状态 ${existing.status}）`);
      console.log('未做任何改动。确需重置密码请加 --force。');
      process.exit(0);
    }
    exec(
      'UPDATE admin_users SET password_hash = ?, name = ?, role = ?, status = ?, session_epoch = session_epoch + 1 WHERE id = ?',
      hashPassword(password), name, role, 'active', existing.id,
    );
    console.log(`已重置：${email}（角色 ${ROLE_LABELS[role]}）`);
    process.exit(0);
  }

  exec(
    'INSERT INTO admin_users (id, email, name, password_hash, role, status, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
    uid(), email, name, hashPassword(password), role, 'active', now(),
  );
  console.log(`已创建管理员：${email}（角色 ${ROLE_LABELS[role]}）`);
  console.log('请立即登录并修改密码（个人中心）。');
}

main();