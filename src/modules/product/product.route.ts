import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireManager } from '../../middleware/authorize.js';
import { createProductHandlers } from './product.controller.js';
import type { ProductRepository } from './product.service.js';

export interface ProductRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  repository?: ProductRepository;
}

export function createProductRouter(options: ProductRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createProductHandlers(options.repository);

  router.get('/api/v1/products', handlers.listPublic);
  router.get('/api/v1/products/:id', handlers.getPublic);

  const managerRouter = Router();
  managerRouter.use(authenticate, requireManager);
  managerRouter.get('/products', handlers.listManager);
  managerRouter.post('/products', handlers.createManager);
  managerRouter.patch('/products/:id', handlers.updateManager);
  managerRouter.delete('/products/:id', handlers.deactivateManager);
  router.use('/api/v1/manager', managerRouter);

  return router;
}
