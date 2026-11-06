/**
 * 管理后台权限目录——**唯一事实源**。
 *
 * 为什么写在代码里而不是做成可配置表：一个"能配置谁有权限"的后台，必须先回答"谁有权配置"，
 * 否则就是一个能自提权的洞。第一期用代码常量 + 类型约束，越权只可能来自改代码（有 code review 与测试）。
 * 菜单同理，见 menu.ts。
 */

export const PERMISSIONS = [
  'dashboard:view',
  'user:read',
  'user:read:pii',
  'user:write',
  'order:read',
  'order:write',
  'billing:read',
  'prompt:read',
  'prompt:write',
  'moderation:read',
  'generation:read',
  'generation:write',
  'feedback:read',
  'feedback:write',
  'lead:read',
  'lead:write',
  'audit:read',
  'admin:manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ADMIN_ROLES = ['super_admin', 'ops', 'support', 'finance'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ROLE_LABELS: Record<AdminRole, string> = {
  super_admin: '超级管理员',
  ops: '运营',
  support: '客服',
  finance: '财务',
};

/**
 * 角色 → 权限。新增权限时不必改这里，但新增角色必须同时补上映射，
 * 否则 permissionsOf 会返回空数组（安全默认：无权限，而不是全权限）。
 */
export const ROLE_PERMISSIONS: Record<AdminRole, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  ops: [
    'dashboard:view',
    'user:read', 'user:read:pii', 'user:write',
    'prompt:read', 'prompt:write',
    'moderation:read', 'generation:read', 'generation:write',
    'feedback:read', 'feedback:write',
    'lead:read', 'lead:write',
  ],
  support: [
    'dashboard:view',
    'user:read',
    'order:read',
    'feedback:read', 'feedback:write',
    'lead:read',
  ],
  finance: [
    'dashboard:view',
    // 财务看得到订单与会话汇总，但**看不到手机号**（PII）
    'user:read',
    'order:read', 'order:write',
    'billing:read',
  ],
};

export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === 'string' && (ADMIN_ROLES as readonly string[]).includes(value);
}

/** 未知或非法角色返回空数组——默认无权限，绝不默认放行。 */
export function permissionsOf(role: string): Permission[] {
  if (!isAdminRole(role)) return [];
  return [...ROLE_PERMISSIONS[role]];
}

export function can(role: string, permission: Permission): boolean {
  return permissionsOf(role).includes(permission);
}

export function canAny(role: string, permissions: readonly Permission[]): boolean {
  const owned = permissionsOf(role);
  return permissions.some((permission) => owned.includes(permission));
}