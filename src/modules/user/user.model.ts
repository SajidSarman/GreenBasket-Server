import mongoose, { Schema } from 'mongoose';
import { USER_ROLES, USER_STATUSES } from './user.types.js';
import type { UserRole, UserStatus } from './user.types.js';

export interface UserRecord {
  authSubject: string;
  name: string;
  email: string;
  photoUrl?: string | null;
  role: UserRole;
  status: UserStatus;
  storeId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserRecord>(
  {
    authSubject: { type: String, required: true, trim: true, unique: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    photoUrl: { type: String, trim: true },
    role: { type: String, enum: USER_ROLES, required: true },
    status: { type: String, enum: USER_STATUSES, required: true },
    storeId: { type: Schema.Types.ObjectId, ref: 'Store' },
  },
  { timestamps: true },
);

export const User =
  mongoose.models.User ?? mongoose.model<UserRecord>('User', userSchema);
