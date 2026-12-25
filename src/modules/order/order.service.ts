import mongoose from 'mongoose';
import { Category } from '../category/category.model.js';
import { Cart } from '../cart/cart.model.js';
import type { CartItemRecord } from '../cart/cart.model.js';
import { CrossStoreCartError } from '../cart/cart.service.js';
import { Product } from '../product/product.model.js';
import { Store } from '../store/store.model.js';
import { Order } from './order.model.js';
import type {
  OrderDeliveryDetails,
  OrderItemRecord,
  OrderRecord,
  OrderStatus,
  OrderTotals,
  PaymentMethod,
  PaymentStatus,
} from './order.model.js';

export const DELIVERY_FEE_MINOR_UNITS = 6000;

export interface OrderItemResponse {
  productId: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  lineTotal: number;
}

export interface OrderResponse {
  id: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  items: OrderItemResponse[];
  deliveryDetails: OrderDeliveryDetails;
  totals: OrderTotals;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderPageQuery {
  page: number;
  limit: number;
}

export interface OrderPage {
  items: OrderResponse[];
  total: number;
}

export interface OrderProduct {
  id: string;
  storeId: string;
  categoryId: string;
  name: string;
  unit: string;
  price: number;
  discountPrice: number | null;
  stock: number;
  isActive: boolean;
  storeActive: boolean;
  categoryActive: boolean;
}

export interface NewOrderRecord {
  orderNumber: string;
  customerId: string;
  storeId: string;
  items: OrderItemResponse[];
  deliveryDetails: OrderDeliveryDetails;
  totals: OrderTotals;
  paymentMethod: PaymentMethod;
  paymentStatus: 'unpaid';
  status: 'pending';
}

export type OrderScope = { customerId: string } | { storeId: string };

export interface OrderTransaction {
  findCart(customerId: string): Promise<Array<{ productId: string; quantity: number }> | null>;
  findProducts(productIds: string[]): Promise<OrderProduct[]>;
  reserveStock(productId: string, storeId: string, quantity: number): Promise<boolean>;
  createOrder(order: NewOrderRecord): Promise<OrderResponse>;
  clearCart(customerId: string): Promise<boolean>;
  findCustomerOrder(id: string, customerId: string): Promise<OrderResponse | null>;
  findManagerOrder(id: string, storeId: string): Promise<OrderResponse | null>;
  updateStatus(
    id: string,
    scope: OrderScope,
    expectedStatus: OrderStatus,
    expectedPaymentStatus: PaymentStatus | undefined,
    status: OrderStatus,
    paymentStatus?: PaymentStatus,
  ): Promise<OrderResponse | null>;
  restoreStock(items: Array<Pick<OrderItemResponse, 'productId' | 'quantity'>>): Promise<void>;
}

export interface OrderRepository {
  withTransaction<T>(work: (transaction: OrderTransaction) => Promise<T>): Promise<T>;
  listCustomerOrders(customerId: string, query: OrderPageQuery): Promise<OrderPage>;
  findCustomerOrder(id: string, customerId: string): Promise<OrderResponse | null>;
  listManagerOrders(storeId: string, query: OrderPageQuery): Promise<OrderPage>;
  findManagerOrder(id: string, storeId: string): Promise<OrderResponse | null>;
  listAdminOrders(query: OrderPageQuery): Promise<OrderPage>;
  findAdminOrder(id: string): Promise<OrderResponse | null>;
}

export interface CreateOrderInput {
  deliveryDetails: OrderDeliveryDetails;
  paymentMethod: PaymentMethod;
}

export interface StripeCancellationGuard {
  expireOrderSession(orderId: string): Promise<'expired' | 'paid'>;
}

export interface OrderServiceOptions {
  stripeCancellation?: StripeCancellationGuard;
}

export interface OrderService {
  create(customerId: string, input: CreateOrderInput): Promise<OrderResponse>;
  listCustomer(customerId: string, query: OrderPageQuery): Promise<OrderPage>;
  getCustomer(customerId: string, orderId: string): Promise<OrderResponse>;
  getManager(storeId: string, orderId: string): Promise<OrderResponse>;
  listAdmin(query: OrderPageQuery): Promise<OrderPage>;
  getAdmin(orderId: string): Promise<OrderResponse>;
  cancelCustomer(customerId: string, orderId: string): Promise<OrderResponse>;
  listManager(storeId: string, query: OrderPageQuery): Promise<OrderPage>;
  updateManagerStatus(
    storeId: string,
    orderId: string,
    status: OrderStatus,
  ): Promise<OrderResponse>;
}

export class EmptyOrderCartError extends Error {
  constructor() {
    super('The cart is empty.');
    this.name = 'EmptyOrderCartError';
  }
}

export class OrderProductUnavailableError extends Error {
  constructor() {
    super('A cart product is no longer available.');
    this.name = 'OrderProductUnavailableError';
  }
}

export class OrderStockUnavailableError extends Error {
  constructor() {
    super('A cart product does not have enough available stock.');
    this.name = 'OrderStockUnavailableError';
  }
}

export class OrderNotFoundError extends Error {
  constructor() {
    super('The order was not found.');
    this.name = 'OrderNotFoundError';
  }
}

export class OrderAlreadyPaidError extends Error {
  constructor() {
    super('A paid order cannot be cancelled.');
    this.name = 'OrderAlreadyPaidError';
  }
}

export class InvalidOrderStatusError extends Error {
  constructor() {
    super('The requested order status transition is not allowed.');
    this.name = 'InvalidOrderStatusError';
  }
}

export class StripeSessionUnavailableError extends Error {
  constructor() {
    super('Stripe session expiration cannot be confirmed yet; retry later.');
    this.name = 'StripeSessionUnavailableError';
  }
}

export class OrderInventoryRestoreError extends Error {
  constructor() {
    super('Reserved inventory could not be restored safely.');
    this.name = 'OrderInventoryRestoreError';
  }
}

export class OrderTotalOverflowError extends Error {
  constructor() {
    super('Order totals exceed the supported integer amount.');
    this.name = 'OrderTotalOverflowError';
  }
}

type PersistedOrder = OrderRecord & { _id: mongoose.Types.ObjectId };

function toOrderResponse(order: PersistedOrder): OrderResponse {
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    customerId: order.customerId.toString(),
    storeId: order.storeId.toString(),
    items: order.items.map((item) => ({
      productId: item.productId.toString(),
      productName: item.productName,
      unit: item.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      discount: item.discount,
      lineTotal: item.lineTotal,
    })),
    deliveryDetails: {
      recipientName: order.deliveryDetails.recipientName,
      phone: order.deliveryDetails.phone,
      address: order.deliveryDetails.address,
      city: order.deliveryDetails.city,
      area: order.deliveryDetails.area,
      ...(order.deliveryDetails.notes !== undefined
        ? { notes: order.deliveryDetails.notes }
        : {}),
    },
    totals: {
      subtotal: order.totals.subtotal,
      discount: order.totals.discount,
      deliveryFee: order.totals.deliveryFee,
      total: order.totals.total,
      currency: order.totals.currency,
    },
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

export function buildOrderProductPipeline(productIds: string[]): mongoose.PipelineStage[] {
  return [
    {
      $match: {
        _id: { $in: productIds.map((id) => new mongoose.Types.ObjectId(id)) },
      },
    },
    {
      $lookup: {
        from: Store.collection.name,
        localField: 'storeId',
        foreignField: '_id',
        pipeline: [{ $project: { status: 1 } }],
        as: '_orderStore',
      },
    },
    {
      $lookup: {
        from: Category.collection.name,
        localField: 'categoryId',
        foreignField: '_id',
        pipeline: [{ $project: { isActive: 1 } }],
        as: '_orderCategory',
      },
    },
    {
      $project: {
        id: { $toString: '$_id' },
        storeId: { $toString: '$storeId' },
        categoryId: { $toString: '$categoryId' },
        name: 1,
        unit: 1,
        price: 1,
        discountPrice: { $ifNull: ['$discountPrice', null] },
        stock: 1,
        isActive: 1,
        storeActive: { $in: ['active', '$_orderStore.status'] },
        categoryActive: { $in: [true, '$_orderCategory.isActive'] },
      },
    },
  ];
}

function createMongooseTransaction(session: Awaited<ReturnType<typeof mongoose.startSession>>): OrderTransaction {
  return {
    async findCart(customerId) {
      const cart = await Cart.findOne({
        customerId: new mongoose.Types.ObjectId(customerId),
      }).session(session).exec();
      return cart
        ? cart.items.map((item: CartItemRecord) => ({
            productId: item.productId.toString(),
            quantity: item.quantity,
          }))
        : null;
    },
    async findProducts(productIds) {
      return Product.aggregate<OrderProduct>(buildOrderProductPipeline(productIds))
        .session(session)
        .exec();
    },
    async reserveStock(productId, storeId, quantity) {
      const result = await Product.updateOne(
        {
          _id: new mongoose.Types.ObjectId(productId),
          storeId: new mongoose.Types.ObjectId(storeId),
          isActive: true,
          stock: { $gte: quantity },
        },
        { $inc: { stock: -quantity } },
        { session },
      ).exec();
      return result.modifiedCount === 1;
    },
    async createOrder(order) {
      const document = new Order({
        ...order,
        customerId: new mongoose.Types.ObjectId(order.customerId),
        storeId: new mongoose.Types.ObjectId(order.storeId),
        items: order.items.map((item) => ({
          ...item,
          productId: new mongoose.Types.ObjectId(item.productId),
        })),
      });
      await document.save({ session });
      return toOrderResponse(document);
    },
    async clearCart(customerId) {
      const result = await Cart.deleteOne({
        customerId: new mongoose.Types.ObjectId(customerId),
      }, { session }).exec();
      return result.deletedCount === 1;
    },
    async findCustomerOrder(id, customerId) {
      const order = await Order.findOne({
        _id: new mongoose.Types.ObjectId(id),
        customerId: new mongoose.Types.ObjectId(customerId),
      }).session(session).exec();
      return order ? toOrderResponse(order) : null;
    },
    async findManagerOrder(id, storeId) {
      const order = await Order.findOne({
        _id: new mongoose.Types.ObjectId(id),
        storeId: new mongoose.Types.ObjectId(storeId),
      }).session(session).exec();
      return order ? toOrderResponse(order) : null;
    },
    async updateStatus(
      id,
      scope,
      expectedStatus,
      expectedPaymentStatus,
      status,
      paymentStatus,
    ) {
      const filter: Record<string, unknown> = {
        _id: new mongoose.Types.ObjectId(id),
        status: expectedStatus,
      };
      if ('customerId' in scope) {
        filter.customerId = new mongoose.Types.ObjectId(scope.customerId);
      } else {
        filter.storeId = new mongoose.Types.ObjectId(scope.storeId);
      }
      if (expectedPaymentStatus) filter.paymentStatus = expectedPaymentStatus;
      const update: Record<string, unknown> = { status };
      if (paymentStatus) update.paymentStatus = paymentStatus;
      const order = await Order.findOneAndUpdate(
        filter,
        { $set: update },
        { returnDocument: 'after', runValidators: true, session },
      ).exec();
      return order ? toOrderResponse(order) : null;
    },
    async restoreStock(items) {
      for (const item of items) {
        const result = await Product.updateOne(
          {
            _id: new mongoose.Types.ObjectId(item.productId),
            stock: { $lte: Number.MAX_SAFE_INTEGER - item.quantity },
          },
          { $inc: { stock: item.quantity } },
          { session },
        ).exec();
        if (result.modifiedCount !== 1) throw new OrderInventoryRestoreError();
      }
    },
  };
}

const orderRepository: OrderRepository = {
  async withTransaction(work) {
    const session = await mongoose.startSession();
    try {
      const result = await session.withTransaction(() =>
        work(createMongooseTransaction(session)));
      if (result === undefined) throw new Error('Order transaction returned no result.');
      return result;
    } finally {
      await session.endSession();
    }
  },
  async listCustomerOrders(customerId, query) {
    const filter = { customerId: new mongoose.Types.ObjectId(customerId) };
    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      Order.countDocuments(filter).exec(),
    ]);
    return { items: orders.map(toOrderResponse), total };
  },
  async findCustomerOrder(id, customerId) {
    const order = await Order.findOne({
      _id: new mongoose.Types.ObjectId(id),
      customerId: new mongoose.Types.ObjectId(customerId),
    }).exec();
    return order ? toOrderResponse(order) : null;
  },
  async listManagerOrders(storeId, query) {
    const filter = { storeId: new mongoose.Types.ObjectId(storeId) };
    const [orders, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      Order.countDocuments(filter).exec(),
    ]);
    return { items: orders.map(toOrderResponse), total };
  },
  async findManagerOrder(id, storeId) {
    const order = await Order.findOne({
      _id: new mongoose.Types.ObjectId(id),
      storeId: new mongoose.Types.ObjectId(storeId),
    }).exec();
    return order ? toOrderResponse(order) : null;
  },
  async listAdminOrders(query) {
    const [orders, total] = await Promise.all([
      Order.find({})
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      Order.countDocuments({}).exec(),
    ]);
    return { items: orders.map(toOrderResponse), total };
  },
  async findAdminOrder(id) {
    const order = await Order.findById(new mongoose.Types.ObjectId(id)).exec();
    return order ? toOrderResponse(order) : null;
  },
};

function safeAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new OrderTotalOverflowError();
  return result;
}

function safeMultiply(left: number, right: number): number {
  const result = left * right;
  if (!Number.isSafeInteger(result)) throw new OrderTotalOverflowError();
  return result;
}

function nextStatus(current: OrderStatus): OrderStatus | undefined {
  const forwardStatuses: OrderStatus[] = [
    'pending',
    'confirmed',
    'processing',
    'ready_for_delivery',
    'out_for_delivery',
    'delivered',
  ];
  const currentIndex = forwardStatuses.indexOf(current);
  return currentIndex >= 0 ? forwardStatuses[currentIndex + 1] : undefined;
}

export function createOrderService(
  repository: OrderRepository = orderRepository,
  options: OrderServiceOptions = {},
): OrderService {
  const stripeCancellation = options.stripeCancellation;

  function validateCancellation(
    order: OrderResponse,
    allowedStatuses: OrderStatus[],
  ): void {
    if (order.paymentStatus === 'paid') throw new OrderAlreadyPaidError();
    if (!allowedStatuses.includes(order.status)) throw new InvalidOrderStatusError();
  }

  async function confirmStripeExpiration(order: OrderResponse): Promise<void> {
    if (order.paymentMethod !== 'stripe') return;
    if (!stripeCancellation) throw new StripeSessionUnavailableError();
    const result = await stripeCancellation.expireOrderSession(order.id);
    if (result === 'paid') throw new OrderAlreadyPaidError();
    if (result !== 'expired') throw new StripeSessionUnavailableError();
  }

  async function cancelOrder(
    transaction: OrderTransaction,
    order: OrderResponse,
    scope: OrderScope,
    allowedStatuses: OrderStatus[],
  ): Promise<OrderResponse> {
    validateCancellation(order, allowedStatuses);

    const cancelled = await transaction.updateStatus(
      order.id,
      scope,
      order.status,
      'unpaid',
      'cancelled',
    );
    if (!cancelled) {
      const latestOrder = 'customerId' in scope
        ? await transaction.findCustomerOrder(order.id, scope.customerId)
        : await transaction.findManagerOrder(order.id, scope.storeId);
      if (latestOrder?.paymentStatus === 'paid') throw new OrderAlreadyPaidError();
      throw new InvalidOrderStatusError();
    }
    await transaction.restoreStock(order.items);
    return cancelled;
  }

  return {
    async create(customerId, input) {
      return repository.withTransaction(async (transaction) => {
        const cartItems = await transaction.findCart(customerId);
        if (!cartItems?.length) throw new EmptyOrderCartError();

        const mergedItems = new Map<string, number>();
        for (const item of cartItems) {
          if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) {
            throw new OrderStockUnavailableError();
          }
          mergedItems.set(item.productId, safeAdd(
            mergedItems.get(item.productId) ?? 0,
            item.quantity,
          ));
        }

        const products = await transaction.findProducts([...mergedItems.keys()]);
        const productsById = new Map(products.map((product) => [product.id, product]));
        if (productsById.size !== mergedItems.size) throw new OrderProductUnavailableError();

        const productStores = new Set(products.map((product) => product.storeId));
        if (productStores.size !== 1) throw new CrossStoreCartError();

        for (const product of products) {
          if (!product.isActive || !product.storeActive || !product.categoryActive) {
            throw new OrderProductUnavailableError();
          }
        }

        const storeId = products[0]?.storeId;
        if (!storeId) throw new OrderProductUnavailableError();

        let subtotal = 0;
        let discount = 0;
        const items: OrderItemResponse[] = [];
        for (const [productId, quantity] of mergedItems) {
          const product = productsById.get(productId);
          if (!product) throw new OrderProductUnavailableError();
          if (quantity > product.stock) throw new OrderStockUnavailableError();
          const payableUnitPrice = product.discountPrice ?? product.price;
          const lineTotal = safeMultiply(payableUnitPrice, quantity);
          const lineDiscount = safeMultiply(product.price - payableUnitPrice, quantity);
          subtotal = safeAdd(subtotal, safeMultiply(product.price, quantity));
          discount = safeAdd(discount, lineDiscount);
          items.push({
            productId,
            productName: product.name,
            unit: product.unit,
            quantity,
            unitPrice: product.price,
            discount: lineDiscount,
            lineTotal,
          });
        }
        const total = safeAdd(subtotal - discount, DELIVERY_FEE_MINOR_UNITS);
        const totals: OrderTotals = {
          subtotal,
          discount,
          deliveryFee: DELIVERY_FEE_MINOR_UNITS,
          total,
          currency: 'BDT',
        };

        for (const [productId, quantity] of mergedItems) {
          if (!await transaction.reserveStock(productId, storeId, quantity)) {
            throw new OrderStockUnavailableError();
          }
        }

        const generatedId = new mongoose.Types.ObjectId().toHexString().toUpperCase();
        const order = await transaction.createOrder({
          orderNumber: `GB-${new Date().getUTCFullYear()}-${generatedId}`,
          customerId,
          storeId,
          items,
          deliveryDetails: input.deliveryDetails,
          totals,
          paymentMethod: input.paymentMethod,
          paymentStatus: 'unpaid',
          status: 'pending',
        });
        if (!await transaction.clearCart(customerId)) throw new EmptyOrderCartError();
        return order;
      });
    },
    async listCustomer(customerId, query) {
      return repository.listCustomerOrders(customerId, query);
    },
    async getCustomer(customerId, orderId) {
      const order = await repository.findCustomerOrder(orderId, customerId);
      if (!order) throw new OrderNotFoundError();
      return order;
    },
    async getManager(storeId, orderId) {
      const order = await repository.findManagerOrder(orderId, storeId);
      if (!order) throw new OrderNotFoundError();
      return order;
    },
    listAdmin(query) {
      return repository.listAdminOrders(query);
    },
    async getAdmin(orderId) {
      const order = await repository.findAdminOrder(orderId);
      if (!order) throw new OrderNotFoundError();
      return order;
    },
    async cancelCustomer(customerId, orderId) {
      const order = await repository.findCustomerOrder(orderId, customerId);
      if (!order) throw new OrderNotFoundError();
      validateCancellation(order, ['pending']);
      await confirmStripeExpiration(order);
      return repository.withTransaction(async (transaction) => {
        const currentOrder = await transaction.findCustomerOrder(orderId, customerId);
        if (!currentOrder) throw new OrderNotFoundError();
        return cancelOrder(
          transaction,
          currentOrder,
          { customerId },
          ['pending'],
        );
      });
    },
    async listManager(storeId, query) {
      return repository.listManagerOrders(storeId, query);
    },
    async updateManagerStatus(storeId, orderId, status) {
      if (status === 'cancelled') {
        const order = await repository.findManagerOrder(orderId, storeId);
        if (!order) throw new OrderNotFoundError();
        validateCancellation(order, ['pending', 'confirmed', 'processing']);
        await confirmStripeExpiration(order);
        return repository.withTransaction(async (transaction) => {
          const currentOrder = await transaction.findManagerOrder(orderId, storeId);
          if (!currentOrder) throw new OrderNotFoundError();
          return cancelOrder(
            transaction,
            currentOrder,
            { storeId },
            ['pending', 'confirmed', 'processing'],
          );
        });
      }

      return repository.withTransaction(async (transaction) => {
        const order = await transaction.findManagerOrder(orderId, storeId);
        if (!order) throw new OrderNotFoundError();
        if (nextStatus(order.status) !== status) throw new InvalidOrderStatusError();
        const paymentStatus = status === 'delivered' &&
          order.paymentMethod === 'cash_on_delivery'
          ? 'paid'
          : undefined;
        const updated = await transaction.updateStatus(
          order.id,
          { storeId },
          order.status,
          undefined,
          status,
          paymentStatus,
        );
        if (!updated) throw new InvalidOrderStatusError();
        return updated;
      });
    },
  };
}
