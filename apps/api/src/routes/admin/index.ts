/**
 * 管理后台路由汇总。
 *
 * 挂载点：`/api/admin/*`（见 app.ts）。所有子路由默认要求管理员会话；
 * 每个写接口再单独声明权限码——两层缺一不可。
 */
import { Router } from 'express';
import { adminAdminsRouter } from './admins';
import { adminAuthRouter } from './auth';
import { adminUsersRouter } from './users';

export const adminRouter = Router();

adminRouter.use('/auth', adminAuthRouter);
adminRouter.use('/admins', adminAdminsRouter);
adminRouter.use('/users', adminUsersRouter);