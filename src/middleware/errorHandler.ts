import type { ErrorRequestHandler } from 'express';
import { sendError } from '../utils/apiResponse.js';

function getErrorType(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('type' in error)) {
    return undefined;
  }

  return typeof error.type === 'string' ? error.type : undefined;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  const errorType = getErrorType(error);

  if (errorType === 'entity.parse.failed') {
    sendError(res, 400, 'INVALID_JSON', 'Request body contains invalid JSON.');
    return;
  }

  if (errorType === 'entity.too.large') {
    sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the allowed size.');
    return;
  }

  sendError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
};
