import mongoose, { Schema } from 'mongoose';
import type { OrderTotals, PaymentMethod } from '../order/order.model.js';

export const PAYMENT_PROVIDERS = ['stripe'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export interface PaymentRecord {
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  customerId: mongoose.Types.ObjectId;
  storeId: mongoose.Types.ObjectId;
  paymentMethod: PaymentMethod;
  provider: PaymentProvider;
  providerReference: string;
  amount: number;
  currency: OrderTotals['currency'];
  paymentStatus: 'unpaid' | 'paid';
  paidAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<PaymentRecord>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, unique: true },
    orderNumber: { type: String, required: true, trim: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    storeId: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    paymentMethod: { type: String, enum: ['stripe', 'cash_on_delivery'], required: true },
    provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
    providerReference: { type: String, required: true, trim: true, unique: true },
    amount: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: 'amount must be an integer.' },
    },
    currency: { type: String, enum: ['BDT'], required: true, default: 'BDT' },
    paymentStatus: { type: String, enum: ['unpaid', 'paid'], required: true, default: 'unpaid' },
    paidAt: { type: Date, default: null },
  },
  { timestamps: true },
);

paymentSchema.index({ paymentStatus: 1, createdAt: -1 });

export const Payment =
  mongoose.models.Payment ?? mongoose.model<PaymentRecord>('Payment', paymentSchema);
