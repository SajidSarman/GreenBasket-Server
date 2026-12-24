import type { RequestHandler, Response } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import {
  AdminManagerNotFoundError,
  AdminManagerStateError,
  adminRepository,
} from './admin.service.js';
import type {
  AdminRepository,
  AdminTransactionQuery,
} from './admin.service.js';

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sendValidationError(res: Response): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'The admin request is invalid.');
}

function sendManagerError(res: Response, error: unknown): boolean {
  if (error instanceof AdminManagerNotFoundError) {
    sendError(res, 404, 'NOT_FOUND', error.message);
    return true;
  }
  if (error instanceof AdminManagerStateError) {
    sendError(res, 409, 'RESOURCE_CONFLICT', error.message);
    return true;
  }
  return false;
}

function hasUnexpectedBody(body: unknown): boolean {
  return body !== undefined && !(isRecord(body) && Object.keys(body).length === 0);
}

function parseTransactionQuery(query: Record<string, unknown>): AdminTransactionQuery | null {
  const allowed = new Set(['paymentStatus', 'page', 'limit']);
  if (Object.keys(query).some((key) => !allowed.has(key))) return null;

  const readInteger = (key: 'page' | 'limit', fallback: number): number | null => {
    const value = query[key];
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  };

  const page = readInteger('page', 1);
  const limit = readInteger('limit', 20);
  if (
    page === null ||
    page < 1 ||
    limit === null ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger((page - 1) * limit)
  ) {
    return null;
  }

  const paymentStatus = query.paymentStatus;
  if (
    paymentStatus !== undefined &&
    paymentStatus !== 'unpaid' &&
    paymentStatus !== 'paid'
  ) {
    return null;
  }

  return {
    ...(paymentStatus !== undefined ? { paymentStatus } : {}),
    page,
    limit,
  };
}

export function createAdminHandlers(repository: AdminRepository = adminRepository): {
  listManagers: RequestHandler;
  activateManager: RequestHandler;
  disableManager: RequestHandler;
  listTransactions: RequestHandler;
} {
  const updateManagerStatus = (
    action: (id: string) => Promise<Awaited<ReturnType<AdminRepository['activateManager']>>>,
  ): RequestHandler => async (req, res) => {
    const id = req.params.id;
    if (!isMongoId(id) || hasUnexpectedBody(req.body)) {
      sendValidationError(res);
      return;
    }
    try {
      sendSuccess(res, await action(id));
    } catch (error) {
      if (sendManagerError(res, error)) return;
      throw error;
    }
  };

  return {
    listManagers: async (_req, res) => {
      sendSuccess(res, await repository.listManagers());
    },

    activateManager: updateManagerStatus((id) => repository.activateManager(id)),

    disableManager: updateManagerStatus((id) => repository.disableManager(id)),

    listTransactions: async (req, res) => {
      const query = parseTransactionQuery(req.query as Record<string, unknown>);
      if (!query) {
        sendValidationError(res);
        return;
      }
      const result = await repository.listTransactions(query);
      res.status(200).json({
        success: true,
        data: result.items,
        meta: {
          page: query.page,
          limit: query.limit,
          total: result.total,
          totalPages: Math.ceil(result.total / query.limit),
        },
      });
    },
  };
}
