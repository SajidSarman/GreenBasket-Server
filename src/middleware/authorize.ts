import type { Request, RequestHandler } from 'express';
import type { UserRole } from '../modules/user/user.types.js';
import { sendError } from '../utils/apiResponse.js';

function requireAnyRole(...roles: UserRole[]): RequestHandler {
  return (req, res, next) => {
    const user = req.authUser;

    if (!user) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    if (user.status !== 'active') {
      const code = user.status === 'pending' && user.role === 'manager'
        ? 'MANAGER_PENDING'
        : user.status === 'pending'
          ? 'ACCOUNT_PENDING'
          : 'USER_DISABLED';
      sendError(res, 403, code, 'This account is not active.');
      return;
    }

    if (!roles.includes(user.role)) {
      sendError(res, 403, 'FORBIDDEN', 'You are not allowed to access this resource.');
      return;
    }

    next();
  };
}

function requireManagerRole(): RequestHandler {
  const checkRole = requireAnyRole('manager');

  return (req, res, next) => {
    checkRole(req, res, () => {
      if (!req.authUser?.storeId) {
        sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
        return;
      }
      next();
    });
  };
}

export const requireCustomer = requireAnyRole('customer');
export const requireManager = requireManagerRole();
export const requireAdmin = requireAnyRole('admin');
export const requireManagerOrAdmin = requireAnyRole('manager', 'admin');

export function managerOwnsStore(req: Request, resourceStoreId: string): boolean {
  const user = req.authUser;
  return user?.role === 'manager' &&
    user.status === 'active' &&
    Boolean(user.storeId) &&
    user.storeId === resourceStoreId;
}
