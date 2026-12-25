import mongoose from 'mongoose';
import { Order } from '../order/order.model.js';
import type {
  OrderRecord,
  OrderStatus,
  OrderTotals,
  PaymentMethod,
  PaymentStatus,
} from '../order/order.model.js';
import {
  DELIVERY_FEE_MINOR_UNITS,
  StripeSessionUnavailableError,
} from '../order/order.service.js';
import { Product } from '../product/product.model.js';
import { Payment } from './payment.model.js';
import type { PaymentRecord } from './payment.model.js';
import { StripeWebhookEvent } from './stripeEvent.model.js';
import {
  StripeEventPayloadError,
  StripeSignatureError,
  constructStripeEvent,
  createStripeClient,
} from './stripe.client.js';
import type { StripeProvider } from './stripe.client.js';

export interface PaymentOrderItem {
  productId: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  lineTotal: number;
}

export interface PaymentOrderInfo {
  id: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  items: PaymentOrderItem[];
  totals: OrderTotals;
}

export interface PaymentView {
  id: string;
  orderId: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  paymentMethod: PaymentMethod;
  provider: 'stripe';
  providerReference: string;
  amount: number;
  currency: OrderTotals['currency'];
  paymentStatus: PaymentStatus;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SaveCheckoutPaymentInput {
  orderId: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  paymentMethod: PaymentMethod;
  providerReference: string;
  amount: number;
  currency: OrderTotals['currency'];
}

export interface PaymentTransaction {
  findPaymentByProviderReference(providerReference: string): Promise<PaymentView | null>;
  findPaymentByOrderId(orderId: string): Promise<PaymentView | null>;
  findOrderById(orderId: string): Promise<PaymentOrderInfo | null>;
  markPaymentPaid(paymentId: string, paidAt: Date): Promise<boolean>;
  markOrderPaid(orderId: string): Promise<boolean>;
  cancelUnpaidStripeOrder(orderId: string): Promise<PaymentOrderInfo | null>;
  restoreStock(items: Array<Pick<PaymentOrderItem, 'productId' | 'quantity'>>): Promise<void>;
}

export interface PaymentRepository {
  findCustomerOrder(orderId: string, customerId: string): Promise<PaymentOrderInfo | null>;
  findPaymentByOrderId(orderId: string): Promise<PaymentView | null>;
  saveCheckoutPayment(input: SaveCheckoutPaymentInput): Promise<PaymentView>;
  claimEvent(eventId: string, type: string): Promise<boolean>;
  releaseEvent(eventId: string): Promise<void>;
  withTransaction<T>(work: (transaction: PaymentTransaction) => Promise<T>): Promise<T>;
}

export interface StripeCheckoutResponse {
  orderId: string;
  orderNumber: string;
  paymentId: string;
  providerReference: string;
  checkoutUrl: string;
  amount: number;
  currency: OrderTotals['currency'];
}

export interface StripeWebhookResult {
  received: true;
  duplicate: boolean;
}

export interface PaymentService {
  createCheckout(
    customerId: string,
    orderId: string,
    customerEmail: string,
  ): Promise<StripeCheckoutResponse>;
  handleWebhook(rawBody: Buffer, signatureHeader: string | undefined): Promise<StripeWebhookResult>;
  expireOrderSession(orderId: string): Promise<'expired' | 'paid'>;
}

export interface PaymentServiceOptions {
  repository?: PaymentRepository;
  stripe: StripeProvider;
  webhookSecret: string;
  authBaseUrl: string;
  now?: () => Date;
}

export class PaymentOrderNotFoundError extends Error {
  constructor() {
    super('The order was not found.');
    this.name = 'PaymentOrderNotFoundError';
  }
}

export class PaymentOrderAlreadyPaidError extends Error {
  constructor() {
    super('This order is already paid.');
    this.name = 'PaymentOrderAlreadyPaidError';
  }
}

export class PaymentOrderNotPayableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentOrderNotPayableError';
  }
}

export class PaymentSignatureInvalidError extends Error {
  constructor() {
    super('The Stripe webhook signature is invalid.');
    this.name = 'PaymentSignatureInvalidError';
  }
}

export class PaymentEventInvalidError extends Error {
  constructor() {
    super('The Stripe webhook event payload is invalid.');
    this.name = 'PaymentEventInvalidError';
  }
}

export class PaymentAmountInvalidError extends Error {
  constructor() {
    super('The order amount cannot be used for payment.');
    this.name = 'PaymentAmountInvalidError';
  }
}

export const CHECKOUT_SESSION_TTL_SECONDS = 31 * 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMongoId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 11000 || error.code === 11001);
}

type PersistedPayment = PaymentRecord & { _id: mongoose.Types.ObjectId };
type PersistedOrder = OrderRecord & { _id: mongoose.Types.ObjectId };

function toPaymentView(payment: PersistedPayment): PaymentView {
  return {
    id: payment._id.toString(),
    orderId: payment.orderId.toString(),
    orderNumber: payment.orderNumber,
    customerId: payment.customerId.toString(),
    storeId: payment.storeId.toString(),
    paymentMethod: payment.paymentMethod,
    provider: payment.provider,
    providerReference: payment.providerReference,
    amount: payment.amount,
    currency: payment.currency,
    paymentStatus: payment.paymentStatus,
    paidAt: payment.paidAt ?? null,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

function toPaymentOrderInfo(order: PersistedOrder): PaymentOrderInfo {
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    customerId: order.customerId.toString(),
    storeId: order.storeId.toString(),
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
    items: order.items.map((item) => ({
      productId: item.productId.toString(),
      productName: item.productName,
      unit: item.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      discount: item.discount,
      lineTotal: item.lineTotal,
    })),
    totals: {
      subtotal: order.totals.subtotal,
      discount: order.totals.discount,
      deliveryFee: order.totals.deliveryFee,
      total: order.totals.total,
      currency: order.totals.currency,
    },
  };
}

function createMongoosePaymentTransaction(
  session: Awaited<ReturnType<typeof mongoose.startSession>>,
): PaymentTransaction {
  return {
    async findPaymentByProviderReference(providerReference) {
      const payment = await Payment.findOne({ providerReference }).session(session).exec();
      return payment ? toPaymentView(payment) : null;
    },
    async findPaymentByOrderId(orderId) {
      const payment = await Payment.findOne({
        orderId: new mongoose.Types.ObjectId(orderId),
      }).session(session).exec();
      return payment ? toPaymentView(payment) : null;
    },
    async findOrderById(orderId) {
      const order = await Order.findById(new mongoose.Types.ObjectId(orderId))
        .session(session)
        .exec();
      return order ? toPaymentOrderInfo(order) : null;
    },
    async markPaymentPaid(paymentId, paidAt) {
      const result = await Payment.updateOne(
        {
          _id: new mongoose.Types.ObjectId(paymentId),
          paymentStatus: 'unpaid',
        },
        { $set: { paymentStatus: 'paid', paidAt } },
        { session },
      ).exec();
      return result.modifiedCount === 1;
    },
    async markOrderPaid(orderId) {
      const result = await Order.updateOne(
        {
          _id: new mongoose.Types.ObjectId(orderId),
          paymentMethod: 'stripe',
          paymentStatus: 'unpaid',
          status: { $ne: 'cancelled' },
        },
        { $set: { paymentStatus: 'paid' } },
        { session },
      ).exec();
      return result.modifiedCount === 1;
    },
    async cancelUnpaidStripeOrder(orderId) {
      const order = await Order.findOneAndUpdate(
        {
          _id: new mongoose.Types.ObjectId(orderId),
          paymentMethod: 'stripe',
          paymentStatus: 'unpaid',
          status: { $ne: 'cancelled' },
        },
        { $set: { status: 'cancelled' } },
        { returnDocument: 'after', runValidators: true, session },
      ).exec();
      return order ? toPaymentOrderInfo(order) : null;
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
        if (result.modifiedCount !== 1) {
          throw new Error('Reserved inventory could not be restored safely.');
        }
      }
    },
  };
}

const mongoPaymentRepository: PaymentRepository = {
  async findCustomerOrder(orderId, customerId) {
    const order = await Order.findOne({
      _id: new mongoose.Types.ObjectId(orderId),
      customerId: new mongoose.Types.ObjectId(customerId),
    }).exec();
    return order ? toPaymentOrderInfo(order) : null;
  },
  async findPaymentByOrderId(orderId) {
    const payment = await Payment.findOne({
      orderId: new mongoose.Types.ObjectId(orderId),
    }).exec();
    return payment ? toPaymentView(payment) : null;
  },
  async saveCheckoutPayment(input) {
    try {
      const payment = await Payment.findOneAndUpdate(
        {
          orderId: new mongoose.Types.ObjectId(input.orderId),
          paymentStatus: 'unpaid',
        },
        {
          $set: {
            orderNumber: input.orderNumber,
            customerId: new mongoose.Types.ObjectId(input.customerId),
            storeId: new mongoose.Types.ObjectId(input.storeId),
            paymentMethod: input.paymentMethod,
            provider: 'stripe',
            providerReference: input.providerReference,
            amount: input.amount,
            currency: input.currency,
          },
          $setOnInsert: {
            paymentStatus: 'unpaid',
            paidAt: null,
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
      ).exec();
      return toPaymentView(payment);
    } catch (error) {
      if (isDuplicateKeyError(error)) throw new PaymentOrderAlreadyPaidError();
      throw error;
    }
  },
  async claimEvent(eventId, type) {
    try {
      await StripeWebhookEvent.create({ eventId, type });
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  },
  async releaseEvent(eventId) {
    await StripeWebhookEvent.deleteOne({ eventId }).exec();
  },
  async withTransaction<T>(work: (transaction: PaymentTransaction) => Promise<T>): Promise<T> {
    const session = await mongoose.startSession();
    try {
      const holder: { value?: T } = {};
      await session.withTransaction(async () => {
        holder.value = await work(createMongoosePaymentTransaction(session));
      });
      return holder.value as T;
    } finally {
      await session.endSession();
    }
  },
};

function calculatePayableAmount(order: PaymentOrderInfo): number {
  if (order.totals.currency !== 'BDT' || order.items.length === 0) {
    throw new PaymentAmountInvalidError();
  }
  let subtotal = 0;
  let discount = 0;
  for (const item of order.items) {
    if (
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      !Number.isSafeInteger(item.unitPrice) ||
      item.unitPrice < 1 ||
      !Number.isSafeInteger(item.discount) ||
      item.discount < 0
    ) {
      throw new PaymentAmountInvalidError();
    }
    const gross = item.unitPrice * item.quantity;
    const nextSubtotal = subtotal + gross;
    const nextDiscount = discount + item.discount;
    if (!Number.isSafeInteger(gross) || !Number.isSafeInteger(nextSubtotal) || !Number.isSafeInteger(nextDiscount)) {
      throw new PaymentAmountInvalidError();
    }
    subtotal = nextSubtotal;
    discount = nextDiscount;
  }
  if (discount > subtotal) throw new PaymentAmountInvalidError();
  const total = subtotal - discount + DELIVERY_FEE_MINOR_UNITS;
  if (!Number.isSafeInteger(total) || total <= 0) throw new PaymentAmountInvalidError();
  if (
    order.totals.subtotal !== subtotal ||
    order.totals.discount !== discount ||
    order.totals.total !== total ||
    order.totals.deliveryFee !== DELIVERY_FEE_MINOR_UNITS
  ) {
    throw new PaymentAmountInvalidError();
  }
  return total;
}

interface ParsedStripeEvent {
  id: string;
  type: string;
  object: Record<string, unknown> | null;
}

const SUPPORTED_EVENTS = new Set(['checkout.session.completed', 'checkout.session.expired']);

function parseStripeEvent(raw: unknown): ParsedStripeEvent {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    raw.id.length === 0 ||
    raw.id.length > 255 ||
    typeof raw.type !== 'string' ||
    raw.type.length === 0 ||
    raw.type.length > 100
  ) {
    throw new PaymentEventInvalidError();
  }
  const object = isRecord(raw.data) && isRecord(raw.data.object) ? raw.data.object : null;
  if (
    SUPPORTED_EVENTS.has(raw.type) &&
    (!object || typeof object.id !== 'string' || object.id.length === 0)
  ) {
    throw new PaymentEventInvalidError();
  }
  return { id: raw.id, type: raw.type, object };
}

function readMetadataOrderId(object: Record<string, unknown>): string | null {
  if (!isRecord(object.metadata)) return null;
  return isMongoId(object.metadata.orderId) ? object.metadata.orderId : null;
}

export function createPaymentService(options: PaymentServiceOptions): PaymentService {
  const repository = options.repository ?? mongoPaymentRepository;
  const stripe = options.stripe;
  const now = options.now ?? (() => new Date());

  async function applyStripeEvent(event: ParsedStripeEvent): Promise<void> {
    if (event.type === 'checkout.session.completed') {
      const object = event.object;
      if (!object || object.payment_status !== 'paid') return;
      const sessionId = object.id as string;
      const amountTotal = object.amount_total;
      const currency = object.currency;
      await repository.withTransaction(async (transaction) => {
        const payment = await transaction.findPaymentByProviderReference(sessionId);
        if (!payment || payment.paymentStatus === 'paid') return;
        if (
          typeof amountTotal !== 'number' ||
          !Number.isSafeInteger(amountTotal) ||
          amountTotal !== payment.amount
        ) {
          return;
        }
        if (
          typeof currency !== 'string' ||
          currency.toLowerCase() !== payment.currency.toLowerCase()
        ) {
          return;
        }
        const metadataOrderId = readMetadataOrderId(object);
        if (metadataOrderId && metadataOrderId !== payment.orderId) return;
        const order = await transaction.findOrderById(payment.orderId);
        if (!order || order.status === 'cancelled') return;
        await transaction.markPaymentPaid(payment.id, now());
        await transaction.markOrderPaid(payment.orderId);
      });
      return;
    }

    if (event.type === 'checkout.session.expired') {
      const object = event.object;
      if (!object) return;
      const sessionId = object.id as string;
      await repository.withTransaction(async (transaction) => {
        const payment = await transaction.findPaymentByProviderReference(sessionId);
        if (!payment) return;
        const metadataOrderId = readMetadataOrderId(object);
        if (metadataOrderId && metadataOrderId !== payment.orderId) return;
        const cancelled = await transaction.cancelUnpaidStripeOrder(payment.orderId);
        if (!cancelled) return;
        await transaction.restoreStock(
          cancelled.items.map(({ productId, quantity }) => ({ productId, quantity })),
        );
      });
    }
  }

  return {
    async createCheckout(customerId, orderId, customerEmail) {
      if (!isMongoId(orderId)) throw new PaymentOrderNotFoundError();
      const order = await repository.findCustomerOrder(orderId, customerId);
      if (!order) throw new PaymentOrderNotFoundError();
      if (order.paymentMethod !== 'stripe') {
        throw new PaymentOrderNotPayableError('This order does not use Stripe checkout.');
      }
      if (order.paymentStatus === 'paid') throw new PaymentOrderAlreadyPaidError();
      if (order.status === 'cancelled') {
        throw new PaymentOrderNotPayableError('This order cannot be paid.');
      }

      const amount = calculatePayableAmount(order);
      const existing = await repository.findPaymentByOrderId(orderId);
      if (existing?.paymentStatus === 'paid') throw new PaymentOrderAlreadyPaidError();
      if (existing) {
        let previous;
        try {
          previous = await stripe.expireCheckoutSession(existing.providerReference);
        } catch {
          throw new StripeSessionUnavailableError();
        }
        if (previous.status === 'complete' || previous.paymentStatus === 'paid') {
          throw new PaymentOrderAlreadyPaidError();
        }
      }

      const created = await stripe.createCheckoutSession({
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerId,
        customerEmail,
        amount,
        currency: order.totals.currency,
        expiresAt: Math.floor(now().getTime() / 1000) + CHECKOUT_SESSION_TTL_SECONDS,
        successUrl: `${options.authBaseUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${options.authBaseUrl}/checkout/cancel?orderId=${encodeURIComponent(order.id)}`,
      });
      const payment = await repository.saveCheckoutPayment({
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerId: order.customerId,
        storeId: order.storeId,
        paymentMethod: order.paymentMethod,
        providerReference: created.id,
        amount,
        currency: order.totals.currency,
      });
      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        paymentId: payment.id,
        providerReference: created.id,
        checkoutUrl: created.url,
        amount,
        currency: order.totals.currency,
      };
    },

    async handleWebhook(rawBody, signatureHeader) {
      let rawEvent: unknown;
      try {
        rawEvent = constructStripeEvent(rawBody, signatureHeader, options.webhookSecret);
      } catch (error) {
        if (error instanceof StripeSignatureError) throw new PaymentSignatureInvalidError();
        if (error instanceof StripeEventPayloadError) throw new PaymentEventInvalidError();
        throw error;
      }
      const event = parseStripeEvent(rawEvent);
      await applyStripeEvent(event);
      const recorded = await repository.claimEvent(event.id, event.type);
      return { received: true, duplicate: !recorded };
    },

    async expireOrderSession(orderId) {
      if (!isMongoId(orderId)) return 'expired';
      const payment = await repository.findPaymentByOrderId(orderId);
      if (!payment) return 'expired';
      if (payment.paymentStatus === 'paid') return 'paid';
      let result;
      try {
        result = await stripe.expireCheckoutSession(payment.providerReference);
      } catch {
        throw new StripeSessionUnavailableError();
      }
      if (result.status === 'complete' || result.paymentStatus === 'paid') return 'paid';
      return 'expired';
    },
  };
}

export function createStripePaymentService(params: {
  secretKey: string;
  webhookSecret: string;
  authBaseUrl: string;
  repository?: PaymentRepository;
  stripe?: StripeProvider;
  now?: () => Date;
}): PaymentService {
  return createPaymentService({
    ...(params.repository ? { repository: params.repository } : {}),
    stripe: params.stripe ?? createStripeClient({ secretKey: params.secretKey }),
    webhookSecret: params.webhookSecret,
    authBaseUrl: params.authBaseUrl,
    ...(params.now ? { now: params.now } : {}),
  });
}
