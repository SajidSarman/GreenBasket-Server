import mongoose from 'mongoose';
import { User } from '../user/user.model.js';
import { Store } from './store.model.js';
import type { StoreStatus } from './store.model.js';

export interface StoreDto {
  _id: string;
  name: string;
  slug: string;
  description: string | null;
  address: string | null;
  contact: string | null;
  status: StoreStatus;
  managerId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoreInput {
  name?: string;
  slug?: string;
  description?: string | null;
  address?: string | null;
  contact?: string | null;
  status?: StoreStatus;
  managerId?: string;
}

export interface StoreRepository {
  list(activeOnly: boolean): Promise<StoreDto[]>;
  findById(id: string, activeOnly: boolean): Promise<StoreDto | null>;
  create(input: StoreInput & { managerId: string; name: string; slug: string }): Promise<StoreDto>;
  update(id: string, input: StoreInput): Promise<StoreDto | null>;
}

export class ManagerNotEligibleError extends Error {
  constructor() {
    super('The selected manager is not eligible for store assignment.');
    this.name = 'ManagerNotEligibleError';
  }
}

export class StoreAssignmentConflictError extends Error {
  constructor() {
    super('The existing store-manager assignment could not be updated.');
    this.name = 'StoreAssignmentConflictError';
  }
}

function toStoreDto(store: {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  description?: string | null;
  address?: string | null;
  contact?: string | null;
  status: StoreStatus;
  managerId: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}, includeManager: boolean): StoreDto {
  return {
    _id: store._id.toString(),
    name: store.name,
    slug: store.slug,
    description: store.description ?? null,
    address: store.address ?? null,
    contact: store.contact ?? null,
    status: store.status,
    ...(includeManager ? { managerId: store.managerId.toString() } : {}),
    createdAt: store.createdAt,
    updatedAt: store.updatedAt,
  };
}

async function assignEligibleManager(
  managerId: string,
  storeId: mongoose.Types.ObjectId,
  session: mongoose.ClientSession,
): Promise<void> {
  const manager = await User.findOneAndUpdate(
    {
      _id: managerId,
      role: 'manager',
      status: 'active',
      $or: [{ storeId: { $exists: false } }, { storeId: null }],
    },
    { $set: { storeId } },
    { returnDocument: 'after', session },
  )
    .select('_id')
    .lean()
    .exec();

  if (!manager) {
    throw new ManagerNotEligibleError();
  }
}

async function inTransaction<T>(
  operation: (session: mongoose.ClientSession) => Promise<T>,
): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await operation(session);
    });
    if (result === undefined) {
      throw new Error('The store transaction completed without a result.');
    }
    return result;
  } finally {
    await session.endSession();
  }
}

export const storeRepository: StoreRepository = {
  async list(activeOnly) {
    const filter = activeOnly ? { status: 'active' as const } : {};
    const stores = await Store.find(filter).sort({ createdAt: -1, _id: -1 }).exec();
    return stores.map((store) => toStoreDto(store, !activeOnly));
  },
  async findById(id, activeOnly) {
    const filter = activeOnly ? { _id: id, status: 'active' as const } : { _id: id };
    const store = await Store.findOne(filter).exec();
    return store ? toStoreDto(store, !activeOnly) : null;
  },
  async create(input) {
    return inTransaction(async (session) => {
      const store = new Store({
        name: input.name,
        slug: input.slug,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.contact !== undefined ? { contact: input.contact } : {}),
        managerId: new mongoose.Types.ObjectId(input.managerId),
        status: input.status ?? 'active',
      });

      await assignEligibleManager(input.managerId, store._id, session);
      await store.save({ session });
      return toStoreDto(store, true);
    });
  },
  async update(id, input) {
    return inTransaction(async (session) => {
      const store = await Store.findById(id).session(session).exec();
      if (!store) return null;

      if (input.managerId && input.managerId !== store.managerId.toString()) {
        await assignEligibleManager(input.managerId, store._id, session);
        const releasedManager = await User.findOneAndUpdate(
          {
            _id: store.managerId,
            role: 'manager',
            storeId: store._id,
          },
          { $unset: { storeId: 1 } },
          { returnDocument: 'after', session },
        )
          .select('_id')
          .lean()
          .exec();
        if (!releasedManager) {
          throw new StoreAssignmentConflictError();
        }
        store.managerId = new mongoose.Types.ObjectId(input.managerId);
      }

      if (input.name !== undefined) store.name = input.name;
      if (input.slug !== undefined) store.slug = input.slug;
      if (input.description !== undefined) store.description = input.description ?? undefined;
      if (input.address !== undefined) store.address = input.address ?? undefined;
      if (input.contact !== undefined) store.contact = input.contact ?? undefined;
      if (input.status !== undefined) store.status = input.status;
      await store.save({ session });
      return toStoreDto(store, true);
    });
  },
};
