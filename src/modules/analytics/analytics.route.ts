import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireAdmin, requireCustomer, requireManager } from '../../middleware/authorize.js';
import { createAnalyticsHandlers } from './analytics.controller.js';
import { createAnalyticsService } from './analytics.service.js';
import type { AnalyticsRepository } from './analytics.service.js';

export interface AnalyticsRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  repository?: AnalyticsRepository;
}

export function createAnalyticsRouter(options: AnalyticsRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createAnalyticsHandlers(createAnalyticsService(options.repository));

  router.get(
    '/api/v1/admin/overview',
    authenticate,
    requireAdmin,
    handlers.adminOverview,
  );
  router.get(
    '/api/v1/manager/overview',
    authenticate,
    requireManager,
    handlers.managerOverview,
  );
  router.get(
    '/api/v1/customer/overview',
    authenticate,
    requireCustomer,
    handlers.customerOverview,
  );

  return router;
}
