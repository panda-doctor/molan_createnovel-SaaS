import { describe, expect, it } from 'vitest';
import { ROUTE_PERMISSIONS, MENU_CATALOG, menusFor, type AdminMenuItem } from './menu';
import {
  ADMIN_ROLES, can, isAdminRole, PERMISSIONS, permissionsOf, ROLE_PERMISSIONS,
  type Permission,
} from './permissions';

/**
 * 权限矩阵测试：后台的边界就靠这些断言守。
 * 一条规则最重要——**默认拒绝**：未知角色、未声明权限的端点，都必须拿不到东西。
 */

function leafPaths(items: readonly AdminMenuItem[]): string[] {
  return items.flatMap((item) => (item.children ? leafPaths(item.children) : item.path ? [item.path] : []));
}

describe('权限目录', () => {
  it('每个角色的权限都在目录内（没有拼错的权限码）', () => {
    const known = new Set<string>(PERMISSIONS);
    for (const role of ADMIN_ROLES) {
      for (const permission of ROLE_PERMISSIONS[role]) {
        expect(known.has(permission), `${role} 含未知权限 ${permission}`).toBe(true);
      }
    }
  });

  it('超管拥有全部权限', () => {
    expect(permissionsOf('super_admin').slice().sort()).toEqual([...PERMISSIONS].sort());
  });

  it('未知/非法角色返回空权限（默认拒绝，不默认放行）', () => {
    expect(permissionsOf('root')).toEqual([]);
    expect(permissionsOf('')).toEqual([]);
    expect(isAdminRole('root')).toBe(false);
  });

  it('运营：能改用户与提示词，但碰不到账务与管理员管理', () => {
    expect(can('ops', 'user:write')).toBe(true);
    expect(can('ops', 'prompt:write')).toBe(true);
    expect(can('ops', 'order:write')).toBe(false);
    expect(can('ops', 'billing:read')).toBe(false);
    expect(can('ops', 'admin:manage')).toBe(false);
  });

  it('客服：只读用户与订单，不能改方案、看不到提示词与 PII', () => {
    expect(can('support', 'user:read')).toBe(true);
    expect(can('support', 'feedback:write')).toBe(true);
    expect(can('support', 'user:write')).toBe(false);
    expect(can('support', 'user:read:pii')).toBe(false);
    expect(can('support', 'prompt:read')).toBe(false);
    expect(can('support', 'order:write')).toBe(false);
  });

  it('财务：能处理订单与对账，但**看不到手机号**（PII 隔离）', () => {
    expect(can('finance', 'order:write')).toBe(true);
    expect(can('finance', 'billing:read')).toBe(true);
    expect(can('finance', 'user:read')).toBe(true);
    expect(can('finance', 'user:read:pii')).toBe(false);
    expect(can('finance', 'prompt:read')).toBe(false);
    expect(can('finance', 'user:write')).toBe(false);
  });
});

describe('菜单裁剪', () => {
  it('超管看到全部叶子菜单', () => {
    expect(leafPaths(menusFor(permissionsOf('super_admin'))).sort())
      .toEqual(leafPaths(MENU_CATALOG).sort());
  });

  it('财务看不到提示词与风控菜单，分组也不会留空壳', () => {
    const menus = menusFor(permissionsOf('finance'));
    const paths = leafPaths(menus);
    expect(paths).toContain('/orders');
    expect(paths).not.toContain('/prompts');
    // 财务没有 moderation/generation 权限，「内容风控」整组应消失
    expect(menus.some((item) => item.key === 'content')).toBe(false);
    // 但有系统管理里的操作日志吗？财务没有 audit:read，整组也应消失
    expect(menus.some((item) => item.key === 'system')).toBe(false);
  });

  it('空权限得到空菜单', () => {
    expect(menusFor([])).toEqual([]);
  });

  it('菜单里的权限码都在路由权限表或权限目录内', () => {
    const known = new Set<string>(PERMISSIONS);
    for (const item of [...leafPaths(MENU_CATALOG)]) {
      expect(ROUTE_PERMISSIONS[item]).toBeTruthy();
    }
    for (const permission of Object.values(ROUTE_PERMISSIONS)) {
      expect(known.has(permission as Permission)).toBe(true);
    }
  });
});