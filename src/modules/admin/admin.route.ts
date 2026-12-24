import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireAdmin } from '../../middleware/authorize.js';
import { createAdminHandlers } from './admin.controller.js';
import type { AdminRepository } from './admin.service.js';

export interface AdminRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  repository?: AdminRepository;
}

export function createAdminRouter(options: AdminRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const handlers = createAdminHandlers(options.repository);

  router.get(
    '/api/v1/admin/managers',
    authenticate,
    requireAdmin,
    handlers.listManagers,
  );
  router.patch(
    '/api/v1/admin/managers/:id/activate',
    authenticate,
    requireAdmin,
    handlers.activateManager,
  );
  router.patch(
    '/api/v1/admin/managers/:id/disable',
    authenticate,
    requireAdmin,
    handlers.disableManager,
  );
  router.get(
    '/api/v1/admin/transactions',
    authenticate,
    requireAdmin,
    handlers.listTransactions,
  );

  return router;
}
