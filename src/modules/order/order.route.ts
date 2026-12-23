import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireCustomer, requireManager } from '../../middleware/authorize.js';
import { createOrderHandlers } from './order.controller.js';
import type { OrderService } from './order.service.js';
import { createOrderService } from './order.service.js';

export interface OrderRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  service?: OrderService;
}

export function createOrderRouter(options: OrderRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createOrderHandlers(options.service ?? createOrderService());

  router.post('/api/v1/orders', authenticate, requireCustomer, handlers.create);
  router.get('/api/v1/orders', authenticate, handlers.listVisible);
  router.get('/api/v1/orders/:id', authenticate, handlers.getVisible);
  router.patch(
    '/api/v1/orders/:id/cancel',
    authenticate,
    requireCustomer,
    handlers.cancelCustomer,
  );

  const managerRouter = Router();
  managerRouter.use(authenticate, requireManager);
  managerRouter.get('/orders', handlers.listManager);
  managerRouter.patch('/orders/:id/status', handlers.updateManagerStatus);
  router.use('/api/v1/manager', managerRouter);
  return router;
}
