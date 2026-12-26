import type { Request, RequestHandler, Response } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { CrossStoreCartError } from '../cart/cart.service.js';
import {
  EmptyOrderCartError,
  InvalidOrderStatusError,
  OrderAlreadyPaidError,
  OrderNotFoundError,
  OrderProductUnavailableError,
  OrderStockUnavailableError,
  OrderTotalOverflowError,
  StripeSessionUnavailableError,
} from './order.service.js';
import type { CreateOrderInput, OrderPageQuery, OrderService } from './order.service.js';
import { DELIVERY_DETAIL_LIMITS } from './order.constants.js';
import { ORDER_STATUSES } from './order.model.js';
import type { OrderStatus } from './order.model.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function isPaymentMethod(value: unknown): value is CreateOrderInput['paymentMethod'] {
  return value === 'stripe' || value === 'cash_on_delivery';
}

function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && ORDER_STATUSES.some((status) => status === value);
}

function parseBoundedString(value: unknown, maxLength: number): string | null {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.trim().length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return null;
  }
  return value.trim();
}

function parseCreateOrderInput(body: unknown): CreateOrderInput | null {
  if (
    !isRecord(body) ||
    Object.keys(body).some((key) => key !== 'deliveryDetails' && key !== 'paymentMethod') ||
    !isRecord(body.deliveryDetails)
  ) {
    return null;
  }
  const details = body.deliveryDetails;
  const allowedDetails = new Set([
    'recipientName',
    'phone',
    'address',
    'city',
    'area',
    'notes',
  ]);
  if (Object.keys(details).some((key) => !allowedDetails.has(key))) return null;

  const recipientName = parseBoundedString(
    details.recipientName,
    DELIVERY_DETAIL_LIMITS.recipientName,
  );
  const phone = parseBoundedString(details.phone, DELIVERY_DETAIL_LIMITS.phone);
  const address = parseBoundedString(details.address, DELIVERY_DETAIL_LIMITS.address);
  const city = parseBoundedString(details.city, DELIVERY_DETAIL_LIMITS.city);
  const area = parseBoundedString(details.area, DELIVERY_DETAIL_LIMITS.area);
  if (!recipientName || !phone || !address || !city || !area) return null;

  let notes: string | undefined;
  if (details.notes !== undefined) {
    if (
      typeof details.notes !== 'string' ||
      details.notes.trim().length > DELIVERY_DETAIL_LIMITS.notes ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(details.notes)
    ) {
      return null;
    }
    notes = details.notes.trim();
  }

  if (!isPaymentMethod(body.paymentMethod)) {
    return null;
  }
  return {
    deliveryDetails: {
      recipientName,
      phone,
      address,
      city,
      area,
      ...(notes !== undefined ? { notes } : {}),
    },
    paymentMethod: body.paymentMethod,
  };
}

function parsePageQuery(query: Record<string, unknown>): OrderPageQuery | null {
  if (Object.keys(query).some((key) => key !== 'page' && key !== 'limit')) return null;
  const parseInteger = (value: unknown): number | undefined | null => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  };
  const parsedPage = parseInteger(query.page);
  const parsedLimit = parseInteger(query.limit);
  const page = parsedPage === undefined ? 1 : parsedPage;
  const limit = parsedLimit === undefined ? 20 : parsedLimit;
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
  return { page, limit };
}

function sendValidationError(res: Response): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'The order request is invalid.');
}

function sendOrderError(res: Response, error: unknown): boolean {
  if (error instanceof EmptyOrderCartError) {
    sendError(res, 422, 'EMPTY_CART', error.message);
    return true;
  }
  if (error instanceof CrossStoreCartError) {
    sendError(res, 422, 'CROSS_STORE_CART', error.message);
    return true;
  }
  if (error instanceof OrderProductUnavailableError) {
    sendError(res, 422, 'PRODUCT_NOT_AVAILABLE', error.message);
    return true;
  }
  if (error instanceof OrderStockUnavailableError) {
    sendError(res, 422, 'INSUFFICIENT_STOCK', error.message);
    return true;
  }
  if (error instanceof OrderTotalOverflowError) {
    sendError(res, 422, 'ORDER_TOTAL_OVERFLOW', error.message);
    return true;
  }
  if (error instanceof OrderNotFoundError) {
    sendError(res, 404, 'NOT_FOUND', error.message);
    return true;
  }
  if (error instanceof OrderAlreadyPaidError) {
    sendError(res, 409, 'ORDER_ALREADY_PAID', error.message);
    return true;
  }
  if (error instanceof InvalidOrderStatusError) {
    sendError(res, 422, 'INVALID_ORDER_STATUS', error.message);
    return true;
  }
  if (error instanceof StripeSessionUnavailableError) {
    sendError(res, 503, 'PAYMENT_SESSION_EXPIRATION_FAILED', error.message);
    return true;
  }
  return false;
}

export function createOrderHandlers(service: OrderService): {
  create: RequestHandler;
  listVisible: RequestHandler;
  getVisible: RequestHandler;
  cancelCustomer: RequestHandler;
  listManager: RequestHandler;
  updateManagerStatus: RequestHandler;
} {
  const run = async (
    req: Request,
    res: Response,
    action: (userId: string) => Promise<unknown>,
    statusCode = 200,
  ): Promise<void> => {
    if (!req.authUser?.id) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }
    try {
      sendSuccess(res, await action(req.authUser.id), statusCode);
    } catch (error) {
      if (sendOrderError(res, error)) return;
      throw error;
    }
  };

  const runManager = async (
    req: Request,
    res: Response,
    action: (storeId: string) => Promise<unknown>,
  ): Promise<void> => {
    if (!req.authUser?.storeId) {
      sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
      return;
    }
    try {
      sendSuccess(res, await action(req.authUser.storeId));
    } catch (error) {
      if (sendOrderError(res, error)) return;
      throw error;
    }
  };

  const sendPage = (
    res: Response,
    items: unknown[],
    query: OrderPageQuery,
    total: number,
  ): void => {
    res.status(200).json({
      success: true,
      data: items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    });
  };

  const runManagerPage = async (
    req: Request,
    res: Response,
    query: OrderPageQuery,
  ): Promise<void> => {
    if (!req.authUser?.storeId) {
      sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
      return;
    }
    try {
      const result = await service.listManager(req.authUser.storeId, query);
      sendPage(res, result.items, query, result.total);
    } catch (error) {
      if (sendOrderError(res, error)) return;
      throw error;
    }
  };

  const runVisiblePage = async (
    req: Request,
    res: Response,
    query: OrderPageQuery,
  ): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    try {
      if (user.role === 'customer') {
        const result = await service.listCustomer(user.id, query);
        sendPage(res, result.items, query, result.total);
        return;
      }
      if (user.role === 'manager') {
        if (!user.storeId) {
          sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
          return;
        }
        const result = await service.listManager(user.storeId, query);
        sendPage(res, result.items, query, result.total);
        return;
      }
      if (user.role === 'admin') {
        const result = await service.listAdmin(query);
        sendPage(res, result.items, query, result.total);
        return;
      }
      sendError(res, 403, 'FORBIDDEN', 'You are not allowed to access this resource.');
    } catch (error) {
      if (sendOrderError(res, error)) return;
      throw error;
    }
  };

  const runVisibleOrder = async (
    req: Request,
    res: Response,
    orderId: string,
  ): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    try {
      if (user.role === 'customer') {
        sendSuccess(res, await service.getCustomer(user.id, orderId));
        return;
      }
      if (user.role === 'manager') {
        if (!user.storeId) {
          sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
          return;
        }
        sendSuccess(res, await service.getManager(user.storeId, orderId));
        return;
      }
      if (user.role === 'admin') {
        sendSuccess(res, await service.getAdmin(orderId));
        return;
      }
      sendError(res, 403, 'FORBIDDEN', 'You are not allowed to access this resource.');
    } catch (error) {
      if (sendOrderError(res, error)) return;
      throw error;
    }
  };

  return {
    create: (req, res) => {
      const input = parseCreateOrderInput(req.body);
      if (!input) {
        sendValidationError(res);
        return;
      }
      return run(req, res, (customerId) => service.create(customerId, input), 201);
    },
    listVisible: async (req, res) => {
      const query = parsePageQuery(req.query);
      if (!query) {
        sendValidationError(res);
        return;
      }
      await runVisiblePage(req, res, query);
    },
    getVisible: (req, res) => {
      const id = req.params.id;
      if (!isMongoId(id)) {
        sendValidationError(res);
        return;
      }
      return runVisibleOrder(req, res, id);
    },
    cancelCustomer: (req, res) => {
      const id = req.params.id;
      if (!isMongoId(id)) {
        sendValidationError(res);
        return;
      }
      return run(req, res, (customerId) => service.cancelCustomer(customerId, id));
    },
    listManager: async (req, res) => {
      const query = parsePageQuery(req.query);
      if (!query) {
        sendValidationError(res);
        return;
      }
      await runManagerPage(req, res, query);
    },
    updateManagerStatus: (req, res) => {
      const id = req.params.id;
      if (
        !isMongoId(id) ||
        !isRecord(req.body) ||
        Object.keys(req.body).length !== 1 ||
        !Object.hasOwn(req.body, 'status') ||
        !isOrderStatus(req.body.status)
      ) {
        sendValidationError(res);
        return;
      }
      const status = req.body.status;
      return runManager(req, res, (storeId) =>
        service.updateManagerStatus(storeId, id, status));
    },
  };
}
