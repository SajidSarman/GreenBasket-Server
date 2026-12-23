import mongoose, { Schema } from 'mongoose';

export interface CartItemRecord {
  productId: mongoose.Types.ObjectId;
  quantity: number;
}

export interface CartRecord {
  customerId: mongoose.Types.ObjectId;
  items: CartItemRecord[];
  createdAt: Date;
  updatedAt: Date;
}

const cartItemSchema = new Schema<CartItemRecord>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: 'quantity must be a positive safe integer.',
      },
    },
  },
  { _id: false },
);

const cartSchema = new Schema<CartRecord>(
  {
    customerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    items: { type: [cartItemSchema], default: [] },
  },
  { timestamps: true },
);

export const Cart =
  mongoose.models.Cart ?? mongoose.model<CartRecord>('Cart', cartSchema);
