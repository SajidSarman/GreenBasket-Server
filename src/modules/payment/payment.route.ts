import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireCustomer } from '../../middleware/authorize.js';
import { createStripeCheckoutHandler } from './payment.controller.js';
import type { PaymentService } from './payment.service.js';

export interface PaymentRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  service: PaymentService;
}

export function createPaymentRouter(options: PaymentRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const checkout = createStripeCheckoutHandler(options.service);

  router.post('/stripe/checkout', authenticate, requireCustomer, checkout);

  return router;
}
