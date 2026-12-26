/// <reference path="../../types/express.d.ts" />
import type { RequestHandler, Response } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import { StripeSessionUnavailableError } from '../order/order.service.js';
import {
  PaymentAmountInvalidError,
  PaymentEventInvalidError,
  PaymentOrderAlreadyPaidError,
  PaymentOrderNotFoundError,
  PaymentOrderNotPayableError,
  PaymentSignatureInvalidError,
} from './payment.service.js';
import type { PaymentService } from './payment.service.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function sendPaymentError(res: Response, error: unknown): boolean {
  if (error instanceof PaymentOrderNotFoundError) {
    sendError(res, 404, 'NOT_FOUND', error.message);
    return true;
  }
  if (error instanceof PaymentOrderAlreadyPaidError) {
    sendError(res, 409, 'ORDER_ALREADY_PAID', error.message);
    return true;
  }
  if (error instanceof PaymentOrderNotPayableError) {
    sendError(res, 422, 'INVALID_ORDER_STATUS', error.message);
    return true;
  }
  if (error instanceof StripeSessionUnavailableError) {
    sendError(res, 503, 'PAYMENT_SESSION_EXPIRATION_FAILED', error.message);
    return true;
  }
  if (error instanceof PaymentSignatureInvalidError) {
    sendError(res, 400, 'PAYMENT_SIGNATURE_INVALID', error.message);
    return true;
  }
  if (error instanceof PaymentEventInvalidError) {
    sendError(res, 400, 'VALIDATION_ERROR', error.message);
    return true;
  }
  if (error instanceof PaymentAmountInvalidError) {
    return false;
  }
  return false;
}

export function createStripeCheckoutHandler(service: PaymentService): RequestHandler {
  return async (req, res) => {
    if (
      !isRecord(req.body) ||
      Object.keys(req.body).length !== 1 ||
      !Object.hasOwn(req.body, 'orderId') ||
      !isMongoId(req.body.orderId)
    ) {
      sendError(res, 400, 'VALIDATION_ERROR', 'The checkout request is invalid.');
      return;
    }
    const user = req.authUser;
    if (!user?.id) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }
    if (!user.email) {
      sendError(res, 401, 'UNAUTHENTICATED', 'The authenticated user record is incomplete.');
      return;
    }
    try {
      const result = await service.createCheckout(user.id, req.body.orderId, user.email);
      sendSuccess(res, result, 200);
    } catch (error) {
      if (sendPaymentError(res, error)) return;
      throw error;
    }
  };
}

export function createStripeWebhookHandler(service: PaymentService): RequestHandler {
  return async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const signature = req.get('stripe-signature');
    try {
      const result = await service.handleWebhook(rawBody, signature);
      sendSuccess(res, result, 200);
    } catch (error) {
      if (sendPaymentError(res, error)) return;
      throw error;
    }
  };
}
