import mongoose, { Schema } from 'mongoose';

export interface ProductRecord {
  storeId: mongoose.Types.ObjectId;
  categoryId: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  imageUrl: string;
  unit: string;
  price: number;
  discountPrice?: number | null;
  stock: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const productSchema = new Schema<ProductRecord>(
  {
    storeId: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 100 },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    imageUrl: { type: String, required: true, trim: true, maxlength: 2048 },
    unit: { type: String, required: true, trim: true, maxlength: 30 },
    price: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: 'price must be an integer.' },
    },
    discountPrice: {
      type: Number,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: 'discountPrice must be an integer.' },
    },
    stock: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: 'stock must be a non-negative integer.' },
    },
    isActive: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

productSchema.pre('validate', function () {
  if (
    this.discountPrice !== undefined &&
    this.discountPrice !== null &&
    this.discountPrice >= this.price
  ) {
    this.invalidate('discountPrice', 'discountPrice must be less than price.');
  }
});

productSchema.index({ storeId: 1, slug: 1 }, { unique: true });
productSchema.index({ isActive: 1, createdAt: -1 });
productSchema.index({ storeId: 1, createdAt: -1 });
productSchema.index({ categoryId: 1, isActive: 1, createdAt: -1 });
productSchema.index({ isActive: 1, stock: 1 });

export const Product =
  mongoose.models.Product ?? mongoose.model<ProductRecord>('Product', productSchema);
