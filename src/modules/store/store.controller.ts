import type { RequestHandler, Response } from 'express';
import {
  ManagerNotEligibleError,
  StoreAssignmentConflictError,
  storeRepository,
} from './store.service.js';
import type { StoreInput, StoreRepository } from './store.service.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStoreInput(body: unknown, create: boolean): StoreInput | null {
  if (!isRecord(body)) return null;
  const keys = Object.keys(body);
  const allowedFields = new Set([
    'name',
    'slug',
    'description',
    'address',
    'contact',
    'status',
    'managerId',
  ]);
  if (
    keys.length === 0 ||
    keys.some((key) => !allowedFields.has(key)) ||
    (create &&
      (!('name' in body) || !('slug' in body) || !('managerId' in body)))
  ) {
    return null;
  }

  const input: StoreInput = {};
  if ('name' in body) {
    if (typeof body.name !== 'string') return null;
    const name = body.name.trim();
    if (name.length === 0 || name.length > 100) return null;
    input.name = name;
  }
  if ('slug' in body) {
    if (typeof body.slug !== 'string') return null;
    const slug = body.slug.trim().toLowerCase();
    if (slug.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      return null;
    }
    input.slug = slug;
  }
  for (const [field, maxLength] of [
    ['description', 500],
    ['address', 300],
    ['contact', 100],
  ] as const) {
    if (field in body) {
      const value = body[field];
      if (value === null) {
        input[field] = null;
      } else if (typeof value === 'string' && value.trim().length <= maxLength) {
        input[field] = value.trim() || null;
      } else {
        return null;
      }
    }
  }
  if ('status' in body) {
    if (body.status !== 'active' && body.status !== 'inactive') return null;
    input.status = body.status;
  }
  if ('managerId' in body) {
    if (!isMongoId(body.managerId)) return null;
    input.managerId = body.managerId;
  }
  return input;
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

function sendValidationError(res: Response): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'The store request is invalid.');
}

function sendStoreError(res: Response, error: unknown): boolean {
  if (error instanceof ManagerNotEligibleError) {
    sendError(res, 409, 'MANAGER_NOT_ELIGIBLE', error.message);
    return true;
  }
  if (error instanceof StoreAssignmentConflictError) {
    sendError(res, 409, 'STORE_ASSIGNMENT_CONFLICT', error.message);
    return true;
  }
  if (isDuplicateKeyError(error)) {
    sendError(res, 409, 'RESOURCE_CONFLICT', 'The store slug or manager assignment already exists.');
    return true;
  }
  return false;
}

export function createStoreHandlers(repository: StoreRepository = storeRepository): {
  listPublic: RequestHandler;
  getPublic: RequestHandler;
  listAdmin: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
} {
  return {
    listPublic: async (_req, res) => {
      sendSuccess(res, await repository.list(true));
    },
    getPublic: async (req, res) => {
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      const store = await repository.findById(req.params.id, true);
      if (!store) {
        sendError(res, 404, 'NOT_FOUND', 'The active store was not found.');
        return;
      }
      sendSuccess(res, store);
    },
    listAdmin: async (_req, res) => {
      sendSuccess(res, await repository.list(false));
    },
    create: async (req, res) => {
      const input = parseStoreInput(req.body, true);
      const name = input?.name;
      const slug = input?.slug;
      const managerId = input?.managerId;
      if (!input || !name || !slug || !managerId) {
        sendValidationError(res);
        return;
      }
      try {
        sendSuccess(res, await repository.create({
          ...input,
          managerId,
          name,
          slug,
        }), 201);
      } catch (error) {
        if (sendStoreError(res, error)) return;
        throw error;
      }
    },
    update: async (req, res) => {
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      const input = parseStoreInput(req.body, false);
      if (!input) {
        sendValidationError(res);
        return;
      }
      try {
        const store = await repository.update(req.params.id, input);
        if (!store) {
          sendError(res, 404, 'NOT_FOUND', 'The store was not found.');
          return;
        }
        sendSuccess(res, store);
      } catch (error) {
        if (sendStoreError(res, error)) return;
        throw error;
      }
    },
  };
}
