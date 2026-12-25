import type { RequestHandler, Response } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import {
  ImageTooLargeError,
  ImageUploadRateLimitedError,
  ImageUploadUnavailableError,
  UnsupportedImageTypeError,
  UploadValidationError,
} from './upload.service.js';
import type { ImageUploadService } from './upload.service.js';

function sendUploadError(res: Response, error: unknown): boolean {
  if (error instanceof UploadValidationError) {
    sendError(res, 400, 'VALIDATION_ERROR', error.message);
    return true;
  }
  if (error instanceof UnsupportedImageTypeError) {
    sendError(res, 400, 'UNSUPPORTED_IMAGE_TYPE', error.message);
    return true;
  }
  if (error instanceof ImageTooLargeError) {
    sendError(res, 413, 'PAYLOAD_TOO_LARGE', error.message);
    return true;
  }
  if (error instanceof ImageUploadRateLimitedError) {
    if (error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    sendError(res, 429, 'RATE_LIMITED', error.message);
    return true;
  }
  if (error instanceof ImageUploadUnavailableError) {
    sendError(res, 503, 'IMAGE_UPLOAD_FAILED', error.message);
    return true;
  }
  return false;
}

export function createUploadImageHandler(service: ImageUploadService): RequestHandler {
  return async (req, res) => {
    if (!Buffer.isBuffer(req.body)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'A multipart/form-data image upload is required.');
      return;
    }

    try {
      const result = await service.uploadImage({
        payload: req.body,
        contentType: req.get('content-type'),
      });
      sendSuccess(res, result);
    } catch (error) {
      if (sendUploadError(res, error)) return;
      throw error;
    }
  };
}
