/**
 * 后台菜单目录——后端下发，前端只负责渲染。
 *
 * 每条菜单绑定一个权限码；`menusFor` 会按权限裁剪并丢掉空分组。
 * 前端不允许自己维护菜单表：否则"隐藏菜单"会和"服务端到底让不让访问"两套逻辑漂移。
 */
import type { Permission } from './permissions';

export interface AdminMenuItem {
  key: string;
  label: string;
  path?: string;
  permission?: Permission;
  children?: AdminMenuItem[];
}

export const MENU_CATALOG: readonly AdminMenuItem[] = [
  { key: 'dashboard', label: '数据看板', path: '/dashboard', permission: 'dashboard:view' },
  { key: 'users', label: '用户管理', path: '/users', permission: 'user:read' },
  { key: 'orders', label: '订单与账务', path: '/orders', permission: 'order:read' },
  { key: 'prompts', label: '提示词管理', path: '/prompts', permission: 'prompt:read' },
  {
    key: 'content',
    label: '内容风控',
    children: [
      { key: 'moderation', label: '审核日志', path: '/content/moderation', permission: 'moderation:read' },
      { key: 'generation', label: '生成日志', path: '/content/generation', permission: 'generation:read' },
    ],
  },
  { key: 'feedback', label: '质量反馈', path: '/feedback', permission: 'feedback:read' },
  { key: 'leads', label: '企业线索', path: '/leads', permission: 'lead:read' },
  {
    key: 'system',
    label: '系统管理',
    children: [
      { key: 'audit', label: '操作日志', path: '/system/audit', permission: 'audit:read' },
      { key: 'admins', label: '管理员', path: '/system/admins', permission: 'admin:manage' },
    ],
  },
];

export function menusFor(permissions: readonly Permission[]): AdminMenuItem[] {
  const allowed = new Set(permissions);

  const filter = (items: readonly AdminMenuItem[]): AdminMenuItem[] => {
    const result: AdminMenuItem[] = [];
    for (const item of items) {
      if (item.children) {
        const children = filter(item.children);
        // 分组本身不放行，只要有一个子项可见就保留
        if (children.length > 0) result.push({ ...item, children });
        continue;
      }
      if (!item.permission || allowed.has(item.permission)) {
        result.push({ ...item });
      }
    }
    return result;
  };

  return filter(MENU_CATALOG);
}

/** 路由 → 权限。前端守卫用它判 403；服务端**不依赖**它做鉴权。 */
export const ROUTE_PERMISSIONS: Record<string, Permission> = {
  '/dashboard': 'dashboard:view',
  '/users': 'user:read',
  '/orders': 'order:read',
  '/prompts': 'prompt:read',
  '/content/moderation': 'moderation:read',
  '/content/generation': 'generation:read',
  '/feedback': 'feedback:read',
  '/leads': 'lead:read',
  '/system/audit': 'audit:read',
  '/system/admins': 'admin:manage',
};