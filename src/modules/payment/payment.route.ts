import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireCustomer } from '../../middleware/authorize.js';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createRateLimiter } from '../../utils/rateLimiter.js';
import type { RateLimiter } from '../../utils/rateLimiter.js';
import { createStripeCheckoutHandler } from './payment.controller.js';
import type { PaymentService } from './payment.service.js';

export const STRIPE_CHECKOUT_RATE_LIMIT_WINDOW_MS = 60_000;
export const STRIPE_CHECKOUT_RATE_LIMIT_MAX_REQUESTS = 10;

export interface PaymentRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  service: PaymentService;
  rateLimiter?: RateLimiter;
}

export function createPaymentRouter(options: PaymentRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const rateLimiter = options.rateLimiter ?? createRateLimiter({
    windowMs: STRIPE_CHECKOUT_RATE_LIMIT_WINDOW_MS,
    maxRequests: STRIPE_CHECKOUT_RATE_LIMIT_MAX_REQUESTS,
  });
  const checkout = createStripeCheckoutHandler(options.service);

  router.post(
    '/stripe/checkout',
    authenticate,
    requireCustomer,
    createRateLimitMiddleware(rateLimiter),
    checkout,
  );

  return router;
}
