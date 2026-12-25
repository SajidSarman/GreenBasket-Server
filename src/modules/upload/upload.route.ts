import express, { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireManagerOrAdmin } from '../../middleware/authorize.js';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createRateLimiter } from '../../utils/rateLimiter.js';
import type { RateLimiter } from '../../utils/rateLimiter.js';
import { createUploadImageHandler } from './upload.controller.js';
import { MAX_IMAGE_MULTIPART_BYTES } from './upload.service.js';
import type { ImageUploadService } from './upload.service.js';

export const IMAGE_UPLOAD_RATE_LIMIT_WINDOW_MS = 60_000;
export const IMAGE_UPLOAD_RATE_LIMIT_MAX_REQUESTS = 20;

export interface UploadRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  service: ImageUploadService;
  rateLimiter?: RateLimiter;
}

export function createUploadRouter(options: UploadRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const rateLimiter = options.rateLimiter ?? createRateLimiter({
    windowMs: IMAGE_UPLOAD_RATE_LIMIT_WINDOW_MS,
    maxRequests: IMAGE_UPLOAD_RATE_LIMIT_MAX_REQUESTS,
  });
  const uploadImage = createUploadImageHandler(options.service);

  router.post(
    '/image',
    authenticate,
    requireManagerOrAdmin,
    createRateLimitMiddleware(rateLimiter),
    express.raw({
      type: 'multipart/form-data',
      limit: MAX_IMAGE_MULTIPART_BYTES,
    }),
    uploadImage,
  );

  return router;
}
