import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireCustomer } from '../../middleware/authorize.js';
import { createCartHandlers } from './cart.controller.js';
import type { CartService } from './cart.service.js';

export interface CartRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  service?: CartService;
}

export function createCartRouter(options: CartRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createCartHandlers(options.service);

  router.use('/api/v1/cart', authenticate, requireCustomer);
  router.get('/api/v1/cart', handlers.get);
  router.put('/api/v1/cart/items', handlers.setItem);
  router.delete('/api/v1/cart/items/:productId', handlers.removeItem);
  router.delete('/api/v1/cart', handlers.clear);

  return router;
}
