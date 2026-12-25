import type { RequestHandler } from 'express';
import mongoose from 'mongoose';
import { Category } from './category.model.js';
import { sendError, sendSuccess } from '../../utils/apiResponse.js';

export interface CategoryDto {
  _id: string;
  name: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CategoryInput {
  name?: string;
  slug?: string;
  description?: string | null;
  imageUrl?: string | null;
}

export interface CategoryListOptions {
  activeOnly: boolean;
  page: number;
  limit: number;
  q?: string;
  sort: 'createdAt:desc' | 'name:asc' | 'name:desc';
}

const CATEGORY_SORTS = ['createdAt:desc', 'name:asc', 'name:desc'] as const;

function isCategorySort(value: unknown): value is CategoryListOptions['sort'] {
  return CATEGORY_SORTS.some((sort) => sort === value);
}

export interface CategoryRepository {
  list(options: CategoryListOptions): Promise<{
    items: CategoryDto[];
    total: number;
  }>;
  findById(id: string, activeOnly: boolean): Promise<CategoryDto | null>;
  create(input: Required<Pick<CategoryInput, 'name' | 'slug'>> & CategoryInput): Promise<CategoryDto>;
  update(id: string, input: CategoryInput): Promise<CategoryDto | null>;
  deactivate(id: string): Promise<CategoryDto | null>;
}

function toCategoryDto(category: {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description?: string | null;
  imageUrl?: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): CategoryDto {
  return {
    _id: category._id.toString(),
    name: category.name,
    slug: category.slug,
    description: category.description ?? null,
    imageUrl: category.imageUrl ?? null,
    isActive: category.isActive,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
  };
}

const categoryRepository: CategoryRepository = {
  async list(options) {
    const filter: {
      isActive?: boolean;
      $or?: Array<{
        name?: RegExp;
        slug?: RegExp;
        description?: RegExp;
      }>;
    } = {};
    if (options.activeOnly) filter.isActive = true;
    if (options.q) {
      const escapedQuery = options.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const expression = new RegExp(escapedQuery, 'i');
      filter.$or = [
        { name: expression },
        { slug: expression },
        { description: expression },
      ];
    }

    const sort: Record<string, 1 | -1> = options.sort === 'name:asc'
      ? { name: 1, _id: 1 }
      : options.sort === 'name:desc'
        ? { name: -1, _id: 1 }
        : { createdAt: -1, _id: -1 };
    const [categories, total] = await Promise.all([
      Category.find(filter)
        .sort(sort)
        .skip((options.page - 1) * options.limit)
        .limit(options.limit)
        .exec(),
      Category.countDocuments(filter).exec(),
    ]);

    return { items: categories.map(toCategoryDto), total };
  },
  async findById(id, activeOnly) {
    const category = activeOnly
      ? await Category.findOne({ _id: id, isActive: true }).exec()
      : await Category.findById(id).exec();
    return category ? toCategoryDto(category) : null;
  },
  async create(input) {
    const category = await Category.create(input);
    return toCategoryDto(category);
  },
  async update(id, input) {
    const category = await Category.findByIdAndUpdate(
      id,
      { $set: input },
      { returnDocument: 'after', runValidators: true },
    ).exec();
    return category ? toCategoryDto(category) : null;
  },
  async deactivate(id) {
    const category = await Category.findByIdAndUpdate(
      id,
      { $set: { isActive: false } },
      { returnDocument: 'after', runValidators: true },
    ).exec();
    return category ? toCategoryDto(category) : null;
  },
};

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCategoryInput(
  body: unknown,
  create: boolean,
): CategoryInput | null {
  if (!isRecord(body)) return null;
  const keys = Object.keys(body);
  const allowedFields = new Set(['name', 'slug', 'description', 'imageUrl']);
  if (
    keys.length === 0 ||
    keys.some((key) => !allowedFields.has(key)) ||
    (create && (!('name' in body) || !('slug' in body)))
  ) {
    return null;
  }

  const input: CategoryInput = {};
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
    if (body.description === null) {
      input.description = null;
    } else if (typeof body.description === 'string' && body.description.trim().length <= 500) {
      input.description = body.description.trim() || null;
    } else {
      return null;
    }
  }
  if ('imageUrl' in body) {
    if (body.imageUrl === null) {
      input.imageUrl = null;
    } else if (typeof body.imageUrl === 'string' && body.imageUrl.trim().length <= 2048) {
      const imageUrl = body.imageUrl.trim();
      if (imageUrl.length === 0) {
        input.imageUrl = null;
      } else {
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
    } else {
      return null;
    }
  }
  return input;
}

function parseListOptions(query: Record<string, unknown>, activeOnly: boolean): CategoryListOptions | null {
  const allowed = new Set(['page', 'limit', 'q', 'sort']);
  if (Object.keys(query).some((key) => !allowed.has(key))) return null;

  const readInteger = (key: 'page' | 'limit', fallback: number): number | null => {
    const value = query[key];
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) return null;
    return parsed;
  };

  const page = readInteger('page', 1);
  const limit = readInteger('limit', 20);
  const q = query.q;
  const sort = query.sort;
  if (
    page === null ||
    page < 1 ||
    limit === null ||
    limit < 1 ||
    limit > 100 ||
    (q !== undefined && (typeof q !== 'string' || q.trim().length > 100)) ||
    (sort !== undefined && !isCategorySort(sort))
  ) {
    return null;
  }

  return {
    activeOnly,
    page,
    limit,
    ...(typeof q === 'string' && q.trim() ? { q: q.trim() } : {}),
    sort: isCategorySort(sort) ? sort : 'createdAt:desc',
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

function sendConflict(res: Parameters<RequestHandler>[1]): void {
  sendError(res, 409, 'RESOURCE_CONFLICT', 'A category with this slug already exists.');
}

function sendValidationError(res: Parameters<RequestHandler>[1]): void {
  sendError(res, 400, 'VALIDATION_ERROR', 'The category request is invalid.');
}

export function createCategoryHandlers(repository = categoryRepository): {
  listPublic: RequestHandler;
  getPublic: RequestHandler;
  listAdmin: RequestHandler;
  create: RequestHandler;
  update: RequestHandler;
  deactivate: RequestHandler;
} {
  const list = (activeOnly: boolean): RequestHandler => async (req, res) => {
    const options = parseListOptions(req.query, activeOnly);
    if (!options) {
      sendValidationError(res);
      return;
    }

    const result = await repository.list(options);
    sendSuccess(res, {
      items: result.items,
      page: options.page,
      limit: options.limit,
      total: result.total,
      totalPages: Math.ceil(result.total / options.limit),
    });
  };

  return {
    listPublic: list(true),
    listAdmin: list(false),
    getPublic: async (req, res) => {
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      const category = await repository.findById(req.params.id, true);
      if (!category) {
        sendError(res, 404, 'NOT_FOUND', 'The active category was not found.');
        return;
      }
      sendSuccess(res, category);
    },
    create: async (req, res) => {
      const input = parseCategoryInput(req.body, true);
      const name = input?.name;
      const slug = input?.slug;
      if (!input || !name || !slug) {
        sendValidationError(res);
        return;
      }
      try {
        sendSuccess(res, await repository.create({ ...input, name, slug }), 201);
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          sendConflict(res);
          return;
        }
        throw error;
      }
    },
    update: async (req, res) => {
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      const input = parseCategoryInput(req.body, false);
      if (!input) {
        sendValidationError(res);
        return;
      }
      try {
        const category = await repository.update(req.params.id, input);
        if (!category) {
          sendError(res, 404, 'NOT_FOUND', 'The category was not found.');
          return;
        }
        sendSuccess(res, category);
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          sendConflict(res);
          return;
        }
        throw error;
      }
    },
    deactivate: async (req, res) => {
      if (!isMongoId(req.params.id)) {
        sendValidationError(res);
        return;
      }
      if (isRecord(req.body) && Object.keys(req.body).length > 0) {
        sendValidationError(res);
        return;
      }
      const category = await repository.deactivate(req.params.id);
      if (!category) {
        sendError(res, 404, 'NOT_FOUND', 'The category was not found.');
        return;
      }
      sendSuccess(res, category);
    },
  };
}
