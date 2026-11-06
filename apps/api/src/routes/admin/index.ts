/**
 * 管理后台路由汇总。
 *
 * 挂载点：`/api/admin/*`（见 app.ts）。所有子路由默认要求管理员会话；
 * 每个写接口再单独声明权限码——两层缺一不可。
 */
import { Router } from 'express';
import { currentAdmin } from '../../admin/session';
import { adminAdminsRouter } from './admins';
import { adminAuditRouter } from './audit';
import { adminAuthRouter } from './auth';
import { adminDashboardRouter } from './dashboard';
import { adminFeedbackRouter } from './feedback';
import { adminGenerationRouter } from './generation';
import { adminLeadsRouter } from './leads';
import { adminModerationRouter } from './moderation';
import { adminOrdersRouter } from './orders';
import { adminPromptsRouter } from './prompts';
import { adminUsersRouter } from './users';

export const adminRouter = Router();

/**
 * 首登强制改密：除 auth/me 与 auth/logout 外，仍使用初始密码的管理员不能访问业务接口。
 * 这里不直接 401：未登录请求仍交给各子路由的 requireAdmin 统一返回 401；
 * 只有"已登录但 must_change_password=1"才 403，前端据此跳 /me。
 */
adminRouter.use((req, res, next) => {
  if (req.path.startsWith('/auth')) {
    next();
    return;
  }

  const admin = currentAdmin(req);
  if (!admin) {
    next();
    return;
  }

  if (admin.mustChangePassword) {
    res.status(403).json({
      error: 'must_change_password',
      message: '请先修改初始密码，再使用管理后台',
    });
    return;
  }

  // 复用本次查询，避免子路由 requireAdmin 再查一次
  req.admin = admin;
  next();
});

adminRouter.use('/auth', adminAuthRouter);
adminRouter.use('/admins', adminAdminsRouter);
adminRouter.use('/audit', adminAuditRouter);
adminRouter.use('/dashboard', adminDashboardRouter);
adminRouter.use('/feedback', adminFeedbackRouter);
adminRouter.use('/jobs', adminGenerationRouter);
adminRouter.use('/leads', adminLeadsRouter);
adminRouter.use('/moderation', adminModerationRouter);
adminRouter.use('/orders', adminOrdersRouter);
adminRouter.use('/prompts', adminPromptsRouter);
adminRouter.use('/users', adminUsersRouter);