import mongoose, { Schema } from 'mongoose';

export interface StripeWebhookEventRecord {
  eventId: string;
  type: string;
  createdAt: Date;
  updatedAt: Date;
}

const stripeWebhookEventSchema = new Schema<StripeWebhookEventRecord>(
  {
    eventId: { type: String, required: true, trim: true, unique: true, maxlength: 255 },
    type: { type: String, required: true, trim: true, maxlength: 100 },
  },
  { timestamps: true },
);

export const StripeWebhookEvent =
  mongoose.models.StripeWebhookEvent ??
  mongoose.model<StripeWebhookEventRecord>('StripeWebhookEvent', stripeWebhookEventSchema);
