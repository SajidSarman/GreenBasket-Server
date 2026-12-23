import mongoose, { Schema } from 'mongoose';

export const STORE_STATUSES = ['active', 'inactive'] as const;
export type StoreStatus = (typeof STORE_STATUSES)[number];

export interface StoreRecord {
  managerId: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description?: string | null;
  address?: string | null;
  contact?: string | null;
  status: StoreStatus;
  createdAt: Date;
  updatedAt: Date;
}

const storeSchema = new Schema<StoreRecord>(
  {
    managerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 500 },
    address: { type: String, trim: true, maxlength: 300 },
    contact: { type: String, trim: true, maxlength: 100 },
    status: { type: String, enum: STORE_STATUSES, required: true, default: 'active' },
  },
  { timestamps: true },
);

storeSchema.index({ slug: 1 }, { unique: true });
storeSchema.index({ status: 1, createdAt: -1 });

export const Store =
  mongoose.models.Store ?? mongoose.model<StoreRecord>('Store', storeSchema);
