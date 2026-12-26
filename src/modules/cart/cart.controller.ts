/// <reference path="../../types/express.d.ts" />
import type { Request, RequestHandler, Response } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import {
  CartInsufficientStockError,
  CartProductUnavailableError,
  CartTotalsOverflowError,
  CrossStoreCartError,
  createCartService,
} from './cart.service.js';
import type { CartService } from './cart.service.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function sendValidationError(res: Response): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'The cart request is invalid.');
}

function sendCartError(res: Response, error: unknown): boolean {
  if (error instanceof CrossStoreCartError) {
    sendError(res, 422, 'CROSS_STORE_CART', error.message);
    return true;
  }
  if (error instanceof CartInsufficientStockError) {
    sendError(res, 422, 'INSUFFICIENT_STOCK', error.message);
    return true;
  }
  if (error instanceof CartProductUnavailableError) {
    sendError(res, 422, 'PRODUCT_NOT_AVAILABLE', error.message);
    return true;
  }
  if (error instanceof CartTotalsOverflowError) {
    sendError(res, 422, 'CART_TOTAL_OVERFLOW', error.message);
    return true;
  }
  return false;
}

export function createCartHandlers(service: CartService = createCartService()): {
  get: RequestHandler;
  setItem: RequestHandler;
  removeItem: RequestHandler;
  clear: RequestHandler;
} {
  const withCustomer = async (
    req: Request,
    res: Response,
    action: (customerId: string) => Promise<unknown>,
  ): Promise<void> => {
    if (!req.authUser?.id) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }
    try {
      sendSuccess(res, await action(req.authUser.id));
    } catch (error) {
      if (sendCartError(res, error)) return;
      throw error;
    }
  };

  return {
    get: (req, res) => withCustomer(req, res, (customerId) => service.get(customerId)),
    setItem: (req, res) => {
      const body = req.body;
      if (
        !isRecord(body) ||
        Object.keys(body).some((key) => key !== 'productId' && key !== 'quantity') ||
        !isMongoId(body.productId) ||
        typeof body.quantity !== 'number' ||
        !Number.isSafeInteger(body.quantity) ||
        body.quantity < 1
      ) {
        sendValidationError(res);
        return;
      }
      const productId = body.productId.toLowerCase();
      const quantity = body.quantity;
      return withCustomer(req, res, (customerId) =>
        service.setItem(customerId, productId, quantity));
    },
    removeItem: (req, res) => {
      const productId = req.params.productId;
      if (!isMongoId(productId)) {
        sendValidationError(res);
        return;
      }
      return withCustomer(req, res, (customerId) =>
        service.removeItem(customerId, productId.toLowerCase()));
    },
    clear: (req, res) => withCustomer(req, res, (customerId) => service.clear(customerId)),
  };
}
