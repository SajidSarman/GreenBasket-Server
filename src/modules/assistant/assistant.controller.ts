import type { RequestHandler, Response } from 'express';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import {
  ASSISTANT_MAX_MESSAGE_LENGTH,
  AssistantMessageInvalidError,
  AssistantRateLimitedError,
  AssistantUnavailableError,
} from './assistant.service.js';
import type { AssistantService } from './assistant.service.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseMessage(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const keys = Object.keys(body);
  if (
    keys.length !== 1 ||
    keys[0] !== 'message' ||
    typeof body.message !== 'string'
  ) {
    return null;
  }
  const message = body.message.trim();
  if (
    message.length === 0 ||
    message.length > ASSISTANT_MAX_MESSAGE_LENGTH ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)
  ) {
    return null;
  }
  return message;
}

function sendAssistantError(res: Response, error: unknown): boolean {
  if (error instanceof AssistantMessageInvalidError) {
    sendError(res, 400, 'VALIDATION_ERROR', error.message);
    return true;
  }
  if (error instanceof AssistantRateLimitedError) {
    if (error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    sendError(res, 429, 'RATE_LIMITED', error.message);
    return true;
  }
  if (error instanceof AssistantUnavailableError) {
    sendError(res, 503, 'ASSISTANT_UNAVAILABLE', error.message);
    return true;
  }
  return false;
}

export function createAssistantChatHandler(service: AssistantService): RequestHandler {
  return async (req, res) => {
    const message = parseMessage(req.body);
    if (!message) {
      sendError(res, 400, 'VALIDATION_ERROR', 'The assistant request is invalid.');
      return;
    }

    try {
      const result = await service.chat(message);
      sendSuccess(res, result);
    } catch (error) {
      if (sendAssistantError(res, error)) return;
      throw error;
    }
  };
}
