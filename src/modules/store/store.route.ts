import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireAdmin } from '../../middleware/authorize.js';
import { createStoreHandlers } from './store.controller.js';
import type { StoreRepository } from './store.service.js';

export interface StoreRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  repository?: StoreRepository;
}

export function createStoreRouter(options: StoreRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createStoreHandlers(options.repository);

  router.get('/api/v1/stores', handlers.listPublic);
  router.get('/api/v1/stores/:id', handlers.getPublic);

  const adminRouter = Router();
  adminRouter.use(authenticate, requireAdmin);
  adminRouter.get('/stores', handlers.listAdmin);
  adminRouter.post('/stores', handlers.create);
  adminRouter.patch('/stores/:id', handlers.update);
  router.use('/api/v1/admin', adminRouter);

  return router;
}
