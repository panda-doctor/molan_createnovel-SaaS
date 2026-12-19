import { Router } from 'express';
import { availableWritingProfileOptions } from '@novel/engine';
import { requireAuth } from '../auth';

export const profilesRouter = Router();

profilesRouter.use(requireAuth);

/** 创作画像可选项：首期四类题材带二级细分，其余一级题材回退 general。 */
profilesRouter.get('/options', (_req, res) => {
  res.json(availableWritingProfileOptions());
});
