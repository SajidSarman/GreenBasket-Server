import mongoose from 'mongoose';
import { Category } from '../category/category.model.js';
import { Product } from '../product/product.model.js';
import { Store } from '../store/store.model.js';
import { Cart } from './cart.model.js';
import type { CartItemRecord } from './cart.model.js';

export interface CartItemResponse {
  productId: string;
  name: string;
  imageUrl: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  lineTotal: number;
}

export interface CartResponse {
  items: CartItemResponse[];
  totalQuantity: number;
  totals: {
    subtotal: number;
    discount: number;
    total: number;
    currency: 'BDT';
  };
}

export interface StoredCartItem {
  productId: string;
  quantity: number;
}

export interface CartProduct {
  id: string;
  storeId: string;
  name: string;
  imageUrl: string;
  unit: string;
  price: number;
  discountPrice: number | null;
  stock: number;
  isActive: boolean;
  storeActive: boolean;
  categoryActive: boolean;
}

export interface CartStorage {
  findByCustomer(customerId: string): Promise<StoredCartItem[] | null>;
  save(customerId: string, items: StoredCartItem[]): Promise<void>;
  clear(customerId: string): Promise<void>;
}

export interface CartCatalog {
  findByIds(productIds: string[]): Promise<CartProduct[]>;
}

export interface CartService {
  get(customerId: string): Promise<CartResponse>;
  setItem(customerId: string, productId: string, quantity: number): Promise<CartResponse>;
  removeItem(customerId: string, productId: string): Promise<CartResponse>;
  clear(customerId: string): Promise<CartResponse>;
}

export class CartProductUnavailableError extends Error {
  constructor() {
    super('The product is not available in an active store and category.');
    this.name = 'CartProductUnavailableError';
  }
}

export class CrossStoreCartError extends Error {
  constructor() {
    super('A cart can contain products from only one store.');
    this.name = 'CrossStoreCartError';
  }
}

export class CartInsufficientStockError extends Error {
  constructor() {
    super('The requested quantity exceeds the available stock.');
    this.name = 'CartInsufficientStockError';
  }
}

export class CartTotalsOverflowError extends Error {
  constructor() {
    super('The cart total exceeds the supported integer amount.');
    this.name = 'CartTotalsOverflowError';
  }
}

const cartStorage: CartStorage = {
  async findByCustomer(customerId) {
    const cart = await Cart.findOne({
      customerId: new mongoose.Types.ObjectId(customerId),
    }).exec();
    return cart
      ? cart.items.map((item: CartItemRecord) => ({
          productId: item.productId.toString(),
          quantity: item.quantity,
        }))
      : null;
  },
  async save(customerId, items) {
    await Cart.findOneAndUpdate(
      { customerId: new mongoose.Types.ObjectId(customerId) },
      {
        $set: {
          items: items.map((item) => ({
            productId: new mongoose.Types.ObjectId(item.productId),
            quantity: item.quantity,
          })),
        },
      },
      { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
    ).exec();
  },
  async clear(customerId) {
    await Cart.deleteOne({
      customerId: new mongoose.Types.ObjectId(customerId),
    }).exec();
  },
};

const cartCatalog: CartCatalog = {
  async findByIds(productIds) {
    if (productIds.length === 0) return [];
    return Product.aggregate<CartProduct>(buildCartCatalogPipeline(productIds)).exec();
  },
};

export function buildCartCatalogPipeline(productIds: string[]): mongoose.PipelineStage[] {
  return [
    {
      $match: {
        _id: {
          $in: productIds.map((id) => new mongoose.Types.ObjectId(id)),
        },
      },
    },
    {
      $lookup: {
        from: Store.collection.name,
        localField: 'storeId',
        foreignField: '_id',
        pipeline: [{ $project: { status: 1 } }],
        as: '_cartStore',
      },
    },
    {
      $lookup: {
        from: Category.collection.name,
        localField: 'categoryId',
        foreignField: '_id',
        pipeline: [{ $project: { isActive: 1 } }],
        as: '_cartCategory',
      },
    },
    {
      $project: {
        id: { $toString: '$_id' },
        storeId: { $toString: '$storeId' },
        name: 1,
        imageUrl: 1,
        unit: 1,
        price: 1,
        discountPrice: { $ifNull: ['$discountPrice', null] },
        stock: 1,
        isActive: 1,
        storeActive: { $in: ['active', '$_cartStore.status'] },
        categoryActive: { $in: [true, '$_cartCategory.isActive'] },
      },
    },
  ];
}

function emptyCart(): CartResponse {
  return {
    items: [],
    totalQuantity: 0,
    totals: { subtotal: 0, discount: 0, total: 0, currency: 'BDT' },
  };
}

function safeAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new CartTotalsOverflowError();
  return result;
}

function safeMultiply(left: number, right: number): number {
  const result = left * right;
  if (!Number.isSafeInteger(result)) throw new CartTotalsOverflowError();
  return result;
}

function buildCartResponse(
  items: StoredCartItem[],
  products: CartProduct[],
): CartResponse {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const response = emptyCart();
  for (const item of items) {
    const product = productsById.get(item.productId);
    if (
      !product ||
      !product.isActive ||
      !product.storeActive ||
      !product.categoryActive
    ) {
      continue;
    }

    const payableUnitPrice = product.discountPrice ?? product.price;
    const lineTotal = safeMultiply(payableUnitPrice, item.quantity);
    const lineDiscount = safeMultiply(product.price - payableUnitPrice, item.quantity);
    response.items.push({
      productId: product.id,
      name: product.name,
      imageUrl: product.imageUrl,
      unit: product.unit,
      quantity: item.quantity,
      unitPrice: product.price,
      discount: lineDiscount,
      lineTotal,
    });
    response.totalQuantity = safeAdd(response.totalQuantity, item.quantity);
    response.totals.subtotal = safeAdd(
      response.totals.subtotal,
      safeMultiply(product.price, item.quantity),
    );
    response.totals.discount = safeAdd(response.totals.discount, lineDiscount);
    response.totals.total = safeAdd(response.totals.total, lineTotal);
  }
  return response;
}

export function createCartService(
  storage: CartStorage = cartStorage,
  catalog: CartCatalog = cartCatalog,
): CartService {
  async function loadProducts(items: StoredCartItem[]): Promise<CartProduct[]> {
    return catalog.findByIds([...new Set(items.map((item) => item.productId))]);
  }

  return {
    async get(customerId) {
      const items = await storage.findByCustomer(customerId);
      if (!items?.length) return emptyCart();
      return buildCartResponse(items, await loadProducts(items));
    },
    async setItem(customerId, productId, quantity) {
      const items = await storage.findByCustomer(customerId) ?? [];
      const nextItems = [...items];
      const products = await catalog.findByIds([
        ...new Set([...items.map((item) => item.productId), productId]),
      ]);
      const productsById = new Map(products.map((product) => [product.id, product]));
      const product = productsById.get(productId);
      if (
        !product ||
        !product.isActive ||
        !product.storeActive ||
        !product.categoryActive
      ) {
        throw new CartProductUnavailableError();
      }

      for (const item of items) {
        const existingProduct = productsById.get(item.productId);
        if (!existingProduct) throw new CartProductUnavailableError();
        if (existingProduct.storeId !== product.storeId) throw new CrossStoreCartError();
      }
      if (quantity > product.stock) throw new CartInsufficientStockError();

      const existingItem = nextItems.find((item) => item.productId === productId);
      if (existingItem) existingItem.quantity = quantity;
      else nextItems.push({ productId, quantity });
      const response = buildCartResponse(nextItems, products);
      await storage.save(customerId, nextItems);
      return response;
    },
    async removeItem(customerId, productId) {
      const items = await storage.findByCustomer(customerId) ?? [];
      const nextItems = items.filter((item) => item.productId !== productId);
      if (nextItems.length !== items.length) await storage.save(customerId, nextItems);
      return buildCartResponse(nextItems, await loadProducts(nextItems));
    },
    async clear(customerId) {
      await storage.clear(customerId);
      return emptyCart();
    },
  };
}
