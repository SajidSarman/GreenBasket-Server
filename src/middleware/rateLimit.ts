/// <reference path="../types/express.d.ts" />
import type { RequestHandler } from 'express';
import { sendError } from '../utils/apiResponse.js';
import type { RateLimiter } from '../utils/rateLimiter.js';

export function createRateLimitMiddleware(limiter: RateLimiter): RequestHandler {
  return (req, res, next) => {
    const userId = req.authUser?.id;
    if (!userId) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    const decision = limiter.consume(userId);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      sendError(res, 429, 'RATE_LIMITED', 'Too many requests. Please try again later.');
      return;
    }

    next();
  };
}
