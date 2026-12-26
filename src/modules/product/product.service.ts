import mongoose from 'mongoose';
import { Category } from '../category/category.model.js';
import { Store } from '../store/store.model.js';
import { Product } from './product.model.js';

export interface ProductDto {
  _id: string;
  storeId: string;
  storeName: string;
  categoryId: string;
  categoryName: string;
  name: string;
  slug: string;
  description: string;
  imageUrl: string;
  unit: string;
  price: number;
  discountPrice: number | null;
  stock: number;
  isActive: boolean;
}

export type PublicProductDto = ProductDto;

export interface ProductInput {
  categoryId?: string;
  name?: string;
  slug?: string;
  description?: string;
  imageUrl?: string;
  unit?: string;
  price?: number;
  discountPrice?: number | null;
  stock?: number;
  isActive?: boolean;
}

export type ProductCreateInput = ProductInput &
  Required<Pick<
    ProductInput,
    'categoryId' | 'name' | 'slug' | 'description' | 'imageUrl' | 'unit' | 'price' | 'stock'
  >>;

export interface ProductQueryOptions {
  page: number;
  limit: number;
  q?: string;
  categoryId?: string;
  storeId?: string;
  minPrice?: number;
  maxPrice?: number;
  availability?: 'in_stock' | 'out_of_stock';
  hasDiscount?: boolean;
  sort: 'createdAt:desc' | 'price:asc' | 'price:desc' | 'name:asc';
}

export interface ProductPage<TProduct = ProductDto> {
  items: TProduct[];
  total: number;
}

export interface ProductRepository {
  listPublic(options: ProductQueryOptions): Promise<ProductPage<PublicProductDto>>;
  findPublicById(id: string): Promise<PublicProductDto | null>;
  listForManager(storeId: string, options: ProductQueryOptions): Promise<ProductPage>;
  createForManager(
    managerId: string,
    storeId: string,
    input: ProductCreateInput,
  ): Promise<ProductDto>;
  updateForManager(
    managerId: string,
    storeId: string,
    id: string,
    input: ProductInput,
  ): Promise<ProductDto | null>;
  deactivateForManager(
    managerId: string,
    storeId: string,
    id: string,
  ): Promise<ProductDto | null>;
}

export class ProductCategoryUnavailableError extends Error {
  constructor() {
    super('The selected category does not exist or is inactive.');
    this.name = 'ProductCategoryUnavailableError';
  }
}

export class ManagerStoreUnavailableError extends Error {
  constructor() {
    super('The manager does not have an active store assignment.');
    this.name = 'ManagerStoreUnavailableError';
  }
}

export class InvalidProductDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidProductDataError';
  }
}

async function toProductDtoWithNames(product: {
  _id: mongoose.Types.ObjectId;
  storeId: mongoose.Types.ObjectId;
  categoryId: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  imageUrl: string;
  unit: string;
  price: number;
  discountPrice?: number | null;
  stock: number;
  isActive: boolean;
}): Promise<ProductDto> {
  const [store, category] = await Promise.all([
    Store.findById(product.storeId).select('name').lean().exec(),
    Category.findById(product.categoryId).select('name').lean().exec(),
  ]);
  return {
    _id: product._id.toString(),
    storeId: product.storeId.toString(),
    storeName: (store as { name?: string } | null)?.name ?? '',
    categoryId: product.categoryId.toString(),
    categoryName: (category as { name?: string } | null)?.name ?? '',
    name: product.name,
    slug: product.slug,
    description: product.description,
    imageUrl: product.imageUrl,
    unit: product.unit,
    price: product.price,
    discountPrice: product.discountPrice ?? null,
    stock: product.stock,
    isActive: product.isActive,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPublicMatch(options: ProductQueryOptions): Record<string, unknown> {
  const match: Record<string, unknown> = { isActive: true };
  if (options.categoryId) {
    match.categoryId = new mongoose.Types.ObjectId(options.categoryId);
  }
  if (options.storeId) {
    match.storeId = new mongoose.Types.ObjectId(options.storeId);
  }
  if (options.availability === 'in_stock') match.stock = { $gt: 0 };
  if (options.availability === 'out_of_stock') match.stock = 0;
  if (options.hasDiscount) {
    match.discountPrice = { $exists: true, $ne: null };
  }
  if (options.q) {
    const expression = new RegExp(escapeRegex(options.q), 'i');
    match.$or = [
      { name: expression },
      { slug: expression },
      { description: expression },
    ];
  }
  return match;
}

function publicRelationStages(): mongoose.PipelineStage[] {
  return [
    {
      $lookup: {
        from: Store.collection.name,
        localField: 'storeId',
        foreignField: '_id',
        pipeline: [{ $match: { status: 'active' } }, { $project: { _id: 1, name: 1 } }],
        as: '_activeStore',
      },
    },
    { $match: { '_activeStore.0': { $exists: true } } },
    {
      $lookup: {
        from: Category.collection.name,
        localField: 'categoryId',
        foreignField: '_id',
        pipeline: [{ $match: { isActive: true } }, { $project: { _id: 1, name: 1 } }],
        as: '_activeCategory',
      },
    },
    { $match: { '_activeCategory.0': { $exists: true } } },
  ];
}

const productProjection = {
  _id: { $toString: '$_id' },
  storeId: { $toString: '$storeId' },
  categoryId: { $toString: '$categoryId' },
  name: 1,
  slug: 1,
  description: 1,
  imageUrl: 1,
  unit: 1,
  price: 1,
  discountPrice: { $ifNull: ['$discountPrice', null] },
  stock: 1,
  isActive: 1,
};

const publicProjection = {
  ...productProjection,
  storeName: { $arrayElemAt: ['$_activeStore.name', 0] },
  categoryName: { $arrayElemAt: ['$_activeCategory.name', 0] },
};

function managerRelationStages(): mongoose.PipelineStage[] {
  return [
    {
      $lookup: {
        from: Store.collection.name,
        localField: 'storeId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, name: 1 } }],
        as: '_store',
      },
    },
    {
      $lookup: {
        from: Category.collection.name,
        localField: 'categoryId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, name: 1 } }],
        as: '_category',
      },
    },
  ];
}

const managerProjection = {
  ...productProjection,
  storeName: { $arrayElemAt: ['$_store.name', 0] },
  categoryName: { $arrayElemAt: ['$_category.name', 0] },
};

export function buildPublicListPipeline(
  options: ProductQueryOptions,
): mongoose.PipelineStage[] {
  const stages: mongoose.PipelineStage[] = [
    { $match: buildPublicMatch(options) },
    ...publicRelationStages(),
  ];
  const hasPriceFilter = options.minPrice !== undefined || options.maxPrice !== undefined;
  const sortsByPrice = options.sort === 'price:asc' || options.sort === 'price:desc';
  if (hasPriceFilter || sortsByPrice) {
    stages.push({ $set: { _effectivePrice: { $ifNull: ['$discountPrice', '$price'] } } });
  }
  if (hasPriceFilter) {
    const paidPrice: Record<string, number> = {};
    if (options.minPrice !== undefined) paidPrice.$gte = options.minPrice;
    if (options.maxPrice !== undefined) paidPrice.$lte = options.maxPrice;
    stages.push({ $match: { _effectivePrice: paidPrice } });
  }
  stages.push({
    $facet: {
      items: [
        { $sort: getSort(options.sort, '_effectivePrice') },
        { $skip: (options.page - 1) * options.limit },
        { $limit: options.limit },
        { $project: publicProjection },
      ],
      total: [{ $count: 'count' }],
    },
  });
  return stages;
}

export function buildPublicDetailPipeline(id: string): mongoose.PipelineStage[] {
  return [
    { $match: { _id: new mongoose.Types.ObjectId(id), isActive: true } },
    ...publicRelationStages(),
    { $limit: 1 },
    { $project: publicProjection },
  ];
}

function getSort(
  sort: ProductQueryOptions['sort'],
  priceField = 'price',
): Record<string, 1 | -1> {
  switch (sort) {
    case 'price:asc':
      return { [priceField]: 1, _id: 1 };
    case 'price:desc':
      return { [priceField]: -1, _id: 1 };
    case 'name:asc':
      return { name: 1, _id: 1 };
    default:
      return { createdAt: -1, _id: -1 };
  }
}

async function assertManagerOwnsStore(
  managerId: string,
  storeId: string,
): Promise<void> {
  const store = await Store.exists({ _id: storeId, managerId });
  if (!store) throw new ManagerStoreUnavailableError();
}

async function assertCategoryActive(categoryId: string): Promise<void> {
  const category = await Category.exists({
    _id: categoryId,
    isActive: true,
  });
  if (!category) throw new ProductCategoryUnavailableError();
}

export const productRepository: ProductRepository = {
  async listPublic(options) {
    const pipeline = buildPublicListPipeline(options);
    const [result] = await Product.aggregate<{
      items: PublicProductDto[];
      total: Array<{ count: number }>;
    }>(pipeline).exec();
    return {
      items: result?.items ?? [],
      total: result?.total[0]?.count ?? 0,
    };
  },
  async findPublicById(id) {
    const pipeline = buildPublicDetailPipeline(id);
    const [product] = await Product.aggregate<PublicProductDto>(pipeline).exec();
    return product ?? null;
  },
  async listForManager(storeId, options) {
    const filter: Record<string, unknown> = {
      storeId: new mongoose.Types.ObjectId(storeId),
    };
    if (options.q) {
      const expression = new RegExp(escapeRegex(options.q), 'i');
      filter.$or = [
        { name: expression },
        { slug: expression },
        { description: expression },
      ];
    }
    const [products, total] = await Promise.all([
      Product.aggregate<ProductDto>(buildManagerListPipeline(filter, options)).exec(),
      Product.countDocuments(filter).exec(),
    ]);
    return { items: products, total };
  },
  async createForManager(managerId, storeId, input) {
    await assertManagerOwnsStore(managerId, storeId);
    await assertCategoryActive(input.categoryId);
    if (input.discountPrice !== undefined && input.discountPrice !== null &&
      input.discountPrice >= input.price) {
      throw new InvalidProductDataError('discountPrice must be less than price.');
    }
    const product = await Product.create({
      ...input,
      storeId: new mongoose.Types.ObjectId(storeId),
      categoryId: new mongoose.Types.ObjectId(input.categoryId),
    });
    return await toProductDtoWithNames(product);
  },
  async updateForManager(managerId, storeId, id, input) {
    await assertManagerOwnsStore(managerId, storeId);
    if (input.categoryId) await assertCategoryActive(input.categoryId);
    const product = await Product.findOne({
      _id: id,
      storeId: new mongoose.Types.ObjectId(storeId),
    }).exec();
    if (!product) return null;

    const nextPrice = input.price ?? product.price;
    const nextDiscountPrice = input.discountPrice === null
      ? undefined
      : input.discountPrice ?? product.discountPrice;
    if (nextDiscountPrice !== undefined && nextDiscountPrice >= nextPrice) {
      throw new InvalidProductDataError('discountPrice must be less than price.');
    }

    if (input.categoryId !== undefined) {
      product.categoryId = new mongoose.Types.ObjectId(input.categoryId);
    }
    if (input.name !== undefined) product.name = input.name;
    if (input.slug !== undefined) product.slug = input.slug;
    if (input.description !== undefined) product.description = input.description;
    if (input.imageUrl !== undefined) product.imageUrl = input.imageUrl;
    if (input.unit !== undefined) product.unit = input.unit;
    if (input.price !== undefined) product.price = input.price;
    if (input.discountPrice !== undefined) {
      product.discountPrice = input.discountPrice ?? undefined;
    }
    if (input.stock !== undefined) product.stock = input.stock;
    if (input.isActive !== undefined) product.isActive = input.isActive;
    await product.save();
    return await toProductDtoWithNames(product);
  },
  async deactivateForManager(managerId, storeId, id) {
    await assertManagerOwnsStore(managerId, storeId);
    const product = await Product.findOneAndUpdate(
      { _id: id, storeId: new mongoose.Types.ObjectId(storeId) },
      { $set: { isActive: false } },
      { returnDocument: 'after', runValidators: true },
    ).exec();
    return product ? await toProductDtoWithNames(product) : null;
  },
};

function buildManagerListPipeline(
  filter: Record<string, unknown>,
  options: ProductQueryOptions,
): mongoose.PipelineStage[] {
  const pipeline: mongoose.PipelineStage[] = [{ $match: filter }, ...managerRelationStages()];
  const sortsByPrice = options.sort === 'price:asc' || options.sort === 'price:desc';
  if (sortsByPrice) {
    pipeline.push({ $set: { _effectivePrice: { $ifNull: ['$discountPrice', '$price'] } } });
  }
  pipeline.push(
    { $sort: getSort(options.sort, '_effectivePrice') },
    { $skip: (options.page - 1) * options.limit },
    { $limit: options.limit },
    { $project: managerProjection },
  );
  return pipeline;
}
