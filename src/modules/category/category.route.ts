import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireAdmin } from '../../middleware/authorize.js';
import { createCategoryHandlers } from './category.controller.js';
import type { CategoryRepository } from './category.controller.js';

export interface CategoryRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  repository?: CategoryRepository;
}

export function createCategoryRouter(options: CategoryRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createCategoryHandlers(options.repository);

  router.get('/api/v1/categories', handlers.listPublic);
  router.get('/api/v1/categories/:id', handlers.getPublic);

  const adminRouter = Router();
  adminRouter.use(authenticate, requireAdmin);
  adminRouter.get('/categories', handlers.listAdmin);
  adminRouter.post('/categories', handlers.create);
  adminRouter.patch('/categories/:id', handlers.update);
  adminRouter.patch('/categories/:id/deactivate', handlers.deactivate);
  router.use('/api/v1/admin', adminRouter);

  return router;
}
