import mongoose, { Schema } from 'mongoose';
import { DELIVERY_DETAIL_LIMITS } from '../order/order.constants.js';
import { USER_ROLES, USER_STATUSES } from './user.types.js';
import type {
  UserDeliveryAddress,
  UserRole,
  UserStatus,
} from './user.types.js';

export interface UserRecord {
  authSubject: string;
  name: string;
  email: string;
  photoUrl?: string | null;
  deliveryAddress?: UserDeliveryAddress | null;
  role: UserRole;
  status: UserStatus;
  storeId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const userDeliveryAddressSchema = new Schema<UserDeliveryAddress>(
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
  },
  { _id: false },
);

const userSchema = new Schema<UserRecord>(
  {
    authSubject: { type: String, required: true, trim: true, unique: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    photoUrl: { type: String, trim: true },
    deliveryAddress: { type: userDeliveryAddressSchema, default: null },
    role: { type: String, enum: USER_ROLES, required: true },
    status: { type: String, enum: USER_STATUSES, required: true },
    storeId: { type: Schema.Types.ObjectId, ref: 'Store' },
  },
  { timestamps: true },
);

export const User =
  mongoose.models.User ?? mongoose.model<UserRecord>('User', userSchema);
