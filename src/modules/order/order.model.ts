import mongoose, { Schema } from 'mongoose';
import { DELIVERY_DETAIL_LIMITS } from './order.constants.js';

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'ready_for_delivery',
  'out_for_delivery',
  'delivered',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_METHODS = ['stripe', 'cash_on_delivery'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['unpaid', 'paid'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface OrderDeliveryDetails {
  recipientName: string;
  phone: string;
  address: string;
  city: string;
  area: string;
  notes?: string;
}

export interface OrderItemRecord {
  productId: mongoose.Types.ObjectId;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  lineTotal: number;
}

export interface OrderTotals {
  subtotal: number;
  discount: number;
  deliveryFee: number;
  total: number;
  currency: 'BDT';
}

export interface OrderRecord {
  orderNumber: string;
  customerId: mongoose.Types.ObjectId;
  storeId: mongoose.Types.ObjectId;
  items: OrderItemRecord[];
  deliveryDetails: OrderDeliveryDetails;
  totals: OrderTotals;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
}

const deliveryDetailsSchema = new Schema<OrderDeliveryDetails>(
  {
    recipientName: {
      type: String,
      required: true,
      trim: true,
      maxlength: DELIVERY_DETAIL_LIMITS.recipientName,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: DELIVERY_DETAIL_LIMITS.phone,
    },
    address: {
      type: String,
      required: true,
      trim: true,
      maxlength: DELIVERY_DETAIL_LIMITS.address,
    },
    city: {
      type: String,
      required: true,
      trim: true,
      maxlength: DELIVERY_DETAIL_LIMITS.city,
    },
    area: {
      type: String,
      required: true,
      trim: true,
      maxlength: DELIVERY_DETAIL_LIMITS.area,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: DELIVERY_DETAIL_LIMITS.notes,
    },
  },
  { _id: false },
);

const orderItemSchema = new Schema<OrderItemRecord>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { type: String, required: true, trim: true, maxlength: 100 },
    unit: { type: String, required: true, trim: true, maxlength: 30 },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: 'quantity must be a positive integer.' },
    },
    unitPrice: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: 'unitPrice must be an integer.' },
    },
    discount: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: 'discount must be an integer.' },
    },
    lineTotal: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: 'lineTotal must be an integer.' },
    },
  },
  { _id: false },
);

const orderTotalsSchema = new Schema<OrderTotals>(
  {
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, enum: ['BDT'], default: 'BDT' },
  },
  { _id: false },
);

const orderSchema = new Schema<OrderRecord>(
  {
    orderNumber: { type: String, required: true, unique: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    storeId: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: { validator: (items: OrderItemRecord[]) => items.length > 0 },
    },
    deliveryDetails: { type: deliveryDetailsSchema, required: true },
    totals: { type: orderTotalsSchema, required: true },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, required: true, default: 'unpaid' },
    status: { type: String, enum: ORDER_STATUSES, required: true, default: 'pending' },
  },
  { timestamps: true },
);

orderSchema.index({ customerId: 1, createdAt: -1 });
orderSchema.index({ storeId: 1, createdAt: -1 });

export const Order =
  mongoose.models.Order ?? mongoose.model<OrderRecord>('Order', orderSchema);
