import mongoose from 'mongoose';
import { Order } from '../order/order.model.js';
import type { PaymentMethod, PaymentStatus } from '../order/order.model.js';
import { Payment } from '../payment/payment.model.js';
import { Store } from '../store/store.model.js';
import { User } from '../user/user.model.js';
import type { UserStatus } from '../user/user.types.js';

export interface AdminManagerDto {
  id: string;
  name: string;
  email: string;
  photoUrl: string | null;
  role: 'manager';
  status: UserStatus;
  storeId: string | null;
  storeName: string | null;
  createdAt: Date;
}

export interface AdminTransactionDto {
  id: string;
  orderId: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  paymentMethod: PaymentMethod;
  amount: number;
  currency: 'BDT';
  paymentStatus: PaymentStatus;
  providerReference: string | null;
  createdAt: Date;
  paidAt: Date | null;
}

export interface AdminTransactionQuery {
  paymentStatus?: PaymentStatus;
  page: number;
  limit: number;
}

export interface AdminTransactionPage {
  items: AdminTransactionDto[];
  total: number;
}

export interface AdminRepository {
  listManagers(): Promise<AdminManagerDto[]>;
  activateManager(id: string): Promise<AdminManagerDto>;
  disableManager(id: string): Promise<AdminManagerDto>;
  listTransactions(query: AdminTransactionQuery): Promise<AdminTransactionPage>;
}

export class AdminManagerNotFoundError extends Error {
  constructor() {
    super('The manager registration was not found.');
    this.name = 'AdminManagerNotFoundError';
  }
}

export class AdminManagerStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminManagerStateError';
  }
}

export function buildAdminManagersPipeline(
  match: Record<string, unknown> = { role: 'manager' },
): mongoose.PipelineStage[] {
  return [
    { $match: match },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $lookup: {
        from: Store.collection.name,
        localField: 'storeId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, name: 1 } }],
        as: '_managerStore',
      },
    },
    {
      $project: {
        _id: 0,
        id: { $toString: '$_id' },
        name: 1,
        email: 1,
        photoUrl: { $ifNull: ['$photoUrl', null] },
        role: 1,
        status: 1,
        storeId: {
          $cond: ['$storeId', { $toString: '$storeId' }, null],
        },
        storeName: {
          $ifNull: [{ $arrayElemAt: ['$_managerStore.name', 0] }, null],
        },
        createdAt: 1,
      },
    },
  ];
}

export function buildAdminTransactionsPipeline(
  query: AdminTransactionQuery,
): mongoose.PipelineStage[] {
  const statusFilter = query.paymentStatus
    ? { paymentStatus: query.paymentStatus }
    : {};
  return [
    { $match: statusFilter },
    {
      $project: {
        _id: 1,
        id: { $toString: '$_id' },
        orderId: { $toString: '$orderId' },
        orderNumber: 1,
        customerId: { $toString: '$customerId' },
        storeId: { $toString: '$storeId' },
        paymentMethod: 1,
        amount: 1,
        currency: 1,
        paymentStatus: 1,
        providerReference: { $ifNull: ['$providerReference', null] },
        createdAt: 1,
        paidAt: { $ifNull: ['$paidAt', null] },
      },
    },
    {
      $unionWith: {
        coll: Order.collection.name,
        pipeline: [
          {
            $match: {
              paymentMethod: 'cash_on_delivery',
              ...statusFilter,
            },
          },
          {
            $project: {
              _id: 1,
              id: { $toString: '$_id' },
              orderId: { $toString: '$_id' },
              orderNumber: 1,
              customerId: { $toString: '$customerId' },
              storeId: { $toString: '$storeId' },
              paymentMethod: 1,
              amount: '$totals.total',
              currency: '$totals.currency',
              paymentStatus: 1,
              providerReference: { $literal: null },
              createdAt: 1,
              paidAt: {
                $cond: [
                  { $eq: ['$paymentStatus', 'paid'] },
                  '$updatedAt',
                  null,
                ],
              },
            },
          },
        ],
      },
    },
    {
      $facet: {
        items: [
          { $sort: { createdAt: -1, _id: -1 } },
          { $skip: (query.page - 1) * query.limit },
          { $limit: query.limit },
          { $project: { _id: 0 } },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ];
}

async function findManagerById(id: string): Promise<AdminManagerDto | null> {
  const [manager] = await User.aggregate<AdminManagerDto>(
    buildAdminManagersPipeline({
      _id: new mongoose.Types.ObjectId(id),
      role: 'manager',
    }),
  ).exec();
  return manager ?? null;
}

export const adminRepository: AdminRepository = {
  async listManagers() {
    return User.aggregate<AdminManagerDto>(buildAdminManagersPipeline()).exec();
  },

  async activateManager(id) {
    const objectId = new mongoose.Types.ObjectId(id);
    const updated = await User.findOneAndUpdate(
      { _id: objectId, role: 'manager', status: 'pending' },
      { $set: { status: 'active' } },
      { returnDocument: 'after', runValidators: true },
    )
      .select('_id')
      .lean()
      .exec();
    if (!updated) {
      const exists = await User.exists({ _id: objectId, role: 'manager' });
      if (!exists) throw new AdminManagerNotFoundError();
      throw new AdminManagerStateError('Only pending managers can be activated.');
    }
    const manager = await findManagerById(id);
    if (!manager) throw new AdminManagerNotFoundError();
    return manager;
  },

  async disableManager(id) {
    const objectId = new mongoose.Types.ObjectId(id);
    const updated = await User.findOneAndUpdate(
      { _id: objectId, role: 'manager', status: { $ne: 'disabled' } },
      { $set: { status: 'disabled' } },
      { returnDocument: 'after', runValidators: true },
    )
      .select('_id')
      .lean()
      .exec();
    if (!updated) {
      const exists = await User.exists({ _id: objectId, role: 'manager' });
      if (!exists) throw new AdminManagerNotFoundError();
      throw new AdminManagerStateError('The manager is already disabled.');
    }
    const manager = await findManagerById(id);
    if (!manager) throw new AdminManagerNotFoundError();
    return manager;
  },

  async listTransactions(query) {
    const [result] = await Payment.aggregate<{
      items: AdminTransactionDto[];
      total: Array<{ count: number }>;
    }>(buildAdminTransactionsPipeline(query)).exec();
    return {
      items: result?.items ?? [],
      total: result?.total[0]?.count ?? 0,
    };
  },
};
