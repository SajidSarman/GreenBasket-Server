import { Router } from 'express';
import { createAuthenticate } from '../../middleware/authenticate.js';
import type { AuthenticateOptions } from '../../middleware/authenticate.js';
import { requireCustomer } from '../../middleware/authorize.js';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createRateLimiter } from '../../utils/rateLimiter.js';
import type { RateLimiter } from '../../utils/rateLimiter.js';
import { createAssistantChatHandler } from './assistant.controller.js';
import type { AssistantService } from './assistant.service.js';

export const ASSISTANT_RATE_LIMIT_WINDOW_MS = 60_000;
export const ASSISTANT_RATE_LIMIT_MAX_REQUESTS = 10;

export interface AssistantRouterOptions {
  authBaseUrl: string;
  findUserBySubject?: AuthenticateOptions['findUserBySubject'];
  service: AssistantService;
  rateLimiter?: RateLimiter;
}

export function createAssistantRouter(options: AssistantRouterOptions): Router {
  const router = Router();
  const authenticate = createAuthenticate({
    authBaseUrl: options.authBaseUrl,
    ...(options.findUserBySubject
      ? { findUserBySubject: options.findUserBySubject }
      : {}),
  });
  const rateLimiter = options.rateLimiter ?? createRateLimiter({
    windowMs: ASSISTANT_RATE_LIMIT_WINDOW_MS,
    maxRequests: ASSISTANT_RATE_LIMIT_MAX_REQUESTS,
  });
  const chat = createAssistantChatHandler(options.service);

  router.post(
    '/chat',
    authenticate,
    requireCustomer,
    createRateLimitMiddleware(rateLimiter),
    chat,
  );

  return router;
}
