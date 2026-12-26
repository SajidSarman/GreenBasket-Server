/// <reference path="../../types/express.d.ts" />
import type { RequestHandler } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import type { AnalyticsService } from './analytics.service.js';

export function createAnalyticsHandlers(service: AnalyticsService): {
  adminOverview: RequestHandler;
  managerOverview: RequestHandler;
  customerOverview: RequestHandler;
} {
  return {
    adminOverview: async (_req, res) => {
      sendSuccess(res, await service.getAdminOverview());
    },
    managerOverview: async (req, res) => {
      const storeId = req.authUser?.storeId;
      if (!storeId) {
        sendError(
          res,
          403,
          'MANAGER_STORE_NOT_ASSIGNED',
          'No store is assigned to this manager.',
        );
        return;
      }
      sendSuccess(res, await service.getManagerOverview(storeId));
    },
    customerOverview: async (req, res) => {
      const customerId = req.authUser?.id;
      if (!customerId) {
        sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
        return;
      }
      sendSuccess(res, await service.getCustomerOverview(customerId));
    },
  };
}
