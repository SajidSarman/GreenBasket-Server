/// <reference path="../../types/express.d.ts" />
import type { RequestHandler, Response } from 'express';
import mongoose from 'mongoose';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';
import type {
  ProductCreateInput,
  ProductInput,
  ProductQueryOptions,
  ProductRepository,
} from './product.service.js';
import {
  InvalidProductDataError,
  ManagerStoreUnavailableError,
  ProductCategoryUnavailableError,
  productRepository,
} from './product.service.js';

const PRODUCT_SORTS = [
  'createdAt:desc',
  'price:asc',
  'price:desc',
  'name:asc',
] as const;

function isProductSort(value: unknown): value is ProductQueryOptions['sort'] {
  return PRODUCT_SORTS.some((sort) => sort === value);
}

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseInteger(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseProductQuery(
  query: Record<string, unknown>,
  managerList: boolean,
): ProductQueryOptions | null {
  const allowedFields = new Set(managerList
    ? ['page', 'limit', 'q', 'sort']
    : [
        'page',
        'limit',
        'q',
        'sort',
        'category',
        'store',
        'minPrice',
        'maxPrice',
        'availability',
        'hasDiscount',
      ]);
  if (Object.keys(query).some((key) => !allowedFields.has(key))) return null;

  const parsedPage = parseInteger(query.page);
  const parsedLimit = parseInteger(query.limit);
  const page = parsedPage === undefined ? 1 : parsedPage;
  const limit = parsedLimit === undefined ? 20 : parsedLimit;
  const minPrice = parseInteger(query.minPrice);
  const maxPrice = parseInteger(query.maxPrice);
  const q = query.q;
  const sort = query.sort;
  const categoryId = query.category;
  const storeId = query.store;
  const availability = query.availability;
  const hasDiscount = query.hasDiscount;
  if (
    page === null ||
    page < 1 ||
    limit === null ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger((page - 1) * limit) ||
    minPrice === null ||
    (minPrice !== undefined && minPrice < 0) ||
    maxPrice === null ||
    (maxPrice !== undefined && maxPrice < 0) ||
    (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) ||
    (q !== undefined && (typeof q !== 'string' || q.trim().length > 100)) ||
    (sort !== undefined && !isProductSort(sort)) ||
    (categoryId !== undefined && !isMongoId(categoryId)) ||
    (storeId !== undefined && !isMongoId(storeId)) ||
    (availability !== undefined &&
      availability !== 'in_stock' &&
      availability !== 'out_of_stock') ||
    (hasDiscount !== undefined && hasDiscount !== 'true')
  ) {
    return null;
  }

  return {
    page,
    limit,
    ...(typeof q === 'string' && q.trim() ? { q: q.trim() } : {}),
    ...(typeof categoryId === 'string' ? { categoryId } : {}),
    ...(typeof storeId === 'string' ? { storeId } : {}),
    ...(minPrice !== undefined ? { minPrice } : {}),
    ...(maxPrice !== undefined ? { maxPrice } : {}),
    ...(availability === 'in_stock' || availability === 'out_of_stock'
      ? { availability }
      : {}),
    ...(hasDiscount === 'true' ? { hasDiscount: true } : {}),
    sort: isProductSort(sort) ? sort : 'createdAt:desc',
  };
}

function parseProductInput(body: unknown, create: boolean): ProductInput | null {
  if (!isRecord(body)) return null;
  const allowedFields = new Set([
    'categoryId',
    'name',
    'slug',
    'description',
    'imageUrl',
    'unit',
    'price',
    'discountPrice',
    'stock',
    'isActive',
  ]);
  const keys = Object.keys(body);
  const requiredOnCreate = [
    'categoryId',
    'name',
    'slug',
    'description',
    'imageUrl',
    'unit',
    'price',
    'stock',
  ];
  if (
    keys.length === 0 ||
    keys.some((key) => !allowedFields.has(key)) ||
    (create && requiredOnCreate.some((key) => !(key in body)))
  ) {
    return null;
  }

  const input: ProductInput = {};
  if ('categoryId' in body) {
    if (!isMongoId(body.categoryId)) return null;
    input.categoryId = body.categoryId;
  }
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
  if ('description' in body) {
    if (
      typeof body.description !== 'string' ||
      body.description.trim().length === 0 ||
      body.description.trim().length > 2000
    ) {
      return null;
    }
    input.description = body.description.trim();
  }
  if ('imageUrl' in body) {
    if (typeof body.imageUrl !== 'string' || body.imageUrl.trim().length > 2048) {
      return null;
    }
    const imageUrl = body.imageUrl.trim();
    try {
      const url = new URL(imageUrl);
      if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username ||
        url.password
      ) {
        return null;
      }
      input.imageUrl = imageUrl;
    } catch {
      return null;
    }
  }
  if ('unit' in body) {
    if (
      typeof body.unit !== 'string' ||
      body.unit.trim().length === 0 ||
      body.unit.trim().length > 30 ||
      /[\u0000-\u001f\u007f]/.test(body.unit)
    ) {
      return null;
    }
    input.unit = body.unit.trim();
  }
  if ('price' in body) {
    if (
      typeof body.price !== 'number' ||
      !Number.isSafeInteger(body.price) ||
      body.price < 1
    ) {
      return null;
    }
    input.price = body.price;
  }
  if ('discountPrice' in body) {
    if (body.discountPrice === null) {
      input.discountPrice = null;
    } else if (
      typeof body.discountPrice === 'number' &&
      Number.isSafeInteger(body.discountPrice) &&
      body.discountPrice >= 0
    ) {
      input.discountPrice = body.discountPrice;
    } else {
      return null;
    }
  }
  if ('stock' in body) {
    if (
      typeof body.stock !== 'number' ||
      !Number.isSafeInteger(body.stock) ||
      body.stock < 0
    ) {
      return null;
    }
    input.stock = body.stock;
  }
  if ('isActive' in body) {
    if (typeof body.isActive !== 'boolean') return null;
    input.isActive = body.isActive;
  }
  return input;
}

function sendValidationError(res: Response): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'The product request is invalid.');
}

function sendProductError(res: Response, error: unknown): boolean {
  if (error instanceof ProductCategoryUnavailableError) {
    sendError(res, 422, 'CATEGORY_NOT_AVAILABLE', error.message);
    return true;
  }
  if (error instanceof ManagerStoreUnavailableError) {
    sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', error.message);
    return true;
  }
  if (error instanceof InvalidProductDataError || error instanceof mongoose.Error.ValidationError) {
    sendValidationError(res);
    return true;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  ) {
    sendError(res, 409, 'RESOURCE_CONFLICT', 'A product with this slug already exists in the store.');
    return true;
  }
  return false;
}

export function createProductHandlers(
  repository: ProductRepository = productRepository,
): {
  listPublic: RequestHandler;
  getPublic: RequestHandler;
  listManager: RequestHandler;
  createManager: RequestHandler;
  updateManager: RequestHandler;
  deactivateManager: RequestHandler;
} {
  const sendPage = (
    res: Response,
    items: unknown[],
    options: ProductQueryOptions,
    total: number,
  ): void => {
    res.status(200).json({
      success: true,
      data: items,
      meta: {
        page: options.page,
        limit: options.limit,
        total,
        totalPages: Math.ceil(total / options.limit),
      },
    });
  };

  return {
    listPublic: async (req, res) => {
      const options = parseProductQuery(req.query, false);
      if (!options) {
        sendValidationError(res);
        return;
      }
      const result = await repository.listPublic(options);
      sendPage(res, result.items, options, result.total);
    },
    getPublic: async (req, res) => {
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      const product = await repository.findPublicById(req.params.id);
      if (!product) {
        sendError(res, 404, 'NOT_FOUND', 'The active product was not found.');
        return;
      }
      sendSuccess(res, product);
    },
    listManager: async (req, res) => {
      const user = req.authUser;
      if (!user?.storeId) {
        sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
        return;
      }
      const options = parseProductQuery(req.query, true);
      if (!options) {
        sendValidationError(res);
        return;
      }
      const result = await repository.listForManager(user.storeId, options);
      sendPage(res, result.items, options, result.total);
    },
    createManager: async (req, res) => {
      const user = req.authUser;
      if (!user?.id || !user.storeId) {
        sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
        return;
      }
      const input = parseProductInput(req.body, true);
      const categoryId = input?.categoryId;
      const name = input?.name;
      const slug = input?.slug;
      const description = input?.description;
      const imageUrl = input?.imageUrl;
      const unit = input?.unit;
      const price = input?.price;
      const stock = input?.stock;
      if (
        !input ||
        !categoryId ||
        !name ||
        !slug ||
        !description ||
        !imageUrl ||
        !unit ||
        price === undefined ||
        stock === undefined
      ) {
        sendValidationError(res);
        return;
      }
      try {
        sendSuccess(res, await repository.createForManager(user.id, user.storeId, {
          ...input,
          categoryId,
          name,
          slug,
          description,
          imageUrl,
          unit,
          price,
          stock,
        }), 201);
      } catch (error) {
        if (sendProductError(res, error)) return;
        throw error;
      }
    },
    updateManager: async (req, res) => {
      const user = req.authUser;
      if (!user?.id || !user.storeId) {
        sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
        return;
      }
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      const input = parseProductInput(req.body, false);
      if (!input) {
        sendValidationError(res);
        return;
      }
      try {
        const product = await repository.updateForManager(
          user.id,
          user.storeId,
          req.params.id,
          input,
        );
        if (!product) {
          sendError(res, 404, 'NOT_FOUND', 'The product was not found in your assigned store.');
          return;
        }
        sendSuccess(res, product);
      } catch (error) {
        if (sendProductError(res, error)) return;
        throw error;
      }
    },
    deactivateManager: async (req, res) => {
      const user = req.authUser;
      if (!user?.id || !user.storeId) {
        sendError(res, 403, 'MANAGER_STORE_NOT_ASSIGNED', 'No store is assigned to this manager.');
        return;
      }
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      try {
        const product = await repository.deactivateForManager(
          user.id,
          user.storeId,
          req.params.id,
        );
        if (!product) {
          sendError(res, 404, 'NOT_FOUND', 'The product was not found in your assigned store.');
          return;
        }
        sendSuccess(res, product);
      } catch (error) {
        if (sendProductError(res, error)) return;
        throw error;
      }
    },
  };
}
