import mongoose from 'mongoose';
import { Category } from '../category/category.model.js';
import { Order } from '../order/order.model.js';
import type { OrderStatus, PaymentStatus } from '../order/order.model.js';
import { Product } from '../product/product.model.js';
import { Store } from '../store/store.model.js';
import { User } from '../user/user.model.js';

export const DHAKA_TIMEZONE = 'Asia/Dhaka';
export const LOW_STOCK_THRESHOLD = 5;
export const RECENT_ORDER_LIMIT = 5;

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface OverviewDateRange {
  start: Date;
  end: Date;
}

export interface OrderStatusCount {
  status: OrderStatus;
  count: number;
}

export interface SalesChartPoint {
  date: string;
  orderCount: number;
  revenue: number;
}

export interface CustomerSpendingPoint {
  date: string;
  amount: number;
}

export interface RecentOrder {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  total: number;
  currency: 'BDT';
  createdAt: Date;
}

export interface AdminOverview {
  summary: {
    totalUsers: number;
    totalCustomers: number;
    totalManagers: number;
    pendingManagers: number;
    totalStores: number;
    totalCategories: number;
    totalProducts: number;
    totalOrders: number;
    paidRevenue: number;
    currency: 'BDT';
  };
  ordersByStatus: OrderStatusCount[];
  salesChart: SalesChartPoint[];
}

export interface ManagerOverview {
  summary: {
    totalProducts: number;
    lowStockProducts: number;
    totalOrders: number;
    pendingOrders: number;
    paidRevenue: number;
    currency: 'BDT';
  };
  ordersByStatus: OrderStatusCount[];
  salesChart: SalesChartPoint[];
  recentOrders: RecentOrder[];
}

export interface CustomerOverview {
  summary: {
    totalOrders: number;
    pendingOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    totalSpent: number;
    currency: 'BDT';
  };
  spendingChart: CustomerSpendingPoint[];
  recentOrders: RecentOrder[];
}

export interface AnalyticsRepository {
  getAdminOverview(range: OverviewDateRange): Promise<AdminOverview>;
  getManagerOverview(storeId: string, range: OverviewDateRange): Promise<ManagerOverview>;
  getCustomerOverview(customerId: string, range: OverviewDateRange): Promise<CustomerOverview>;
}

export interface AnalyticsService {
  getAdminOverview(): Promise<AdminOverview>;
  getManagerOverview(storeId: string): Promise<ManagerOverview>;
  getCustomerOverview(customerId: string): Promise<CustomerOverview>;
}

type RecentOrderScope = { storeId: string } | { customerId: string };

export function getLast30DaysDhakaRange(now: Date = new Date()): OverviewDateRange {
  const shifted = new Date(now.getTime() + DHAKA_OFFSET_MS);
  const startOfTodayShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  const end = new Date(startOfTodayShifted - DHAKA_OFFSET_MS + DAY_MS);
  const start = new Date(end.getTime() - 30 * DAY_MS);
  return { start, end };
}

function scopeMatch(storeId?: string): Record<string, unknown> {
  return storeId
    ? { storeId: new mongoose.Types.ObjectId(storeId) }
    : {};
}

export function buildOrdersByStatusPipeline(storeId?: string): mongoose.PipelineStage[] {
  return [
    { $match: scopeMatch(storeId) },
    { $group: { _id: '$status', count: { $sum: 1 } } },
    { $project: { _id: 0, status: '$_id', count: 1 } },
    { $sort: { status: 1 } },
  ];
}

export function buildPaidRevenuePipeline(storeId?: string): mongoose.PipelineStage[] {
  return [
    {
      $match: {
        ...scopeMatch(storeId),
        paymentStatus: 'paid',
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: '$totals.total' },
      },
    },
    { $project: { _id: 0, total: 1 } },
  ];
}

export function buildSalesChartPipeline(
  range: OverviewDateRange,
  storeId?: string,
): mongoose.PipelineStage[] {
  return [
    {
      $match: {
        ...scopeMatch(storeId),
        createdAt: { $gte: range.start, $lt: range.end },
      },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$createdAt',
            timezone: DHAKA_TIMEZONE,
          },
        },
        orderCount: { $sum: 1 },
        revenue: {
          $sum: {
            $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totals.total', 0],
          },
        },
      },
    },
    { $project: { _id: 0, date: '$_id', orderCount: 1, revenue: 1 } },
    { $sort: { date: 1 } },
  ];
}

export function buildCustomerSpendingChartPipeline(
  customerId: string,
  range: OverviewDateRange,
): mongoose.PipelineStage[] {
  return [
    {
      $match: {
        customerId: new mongoose.Types.ObjectId(customerId),
        paymentStatus: 'paid',
        createdAt: { $gte: range.start, $lt: range.end },
      },
    },
    {
      $group: {
        _id: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$createdAt',
            timezone: DHAKA_TIMEZONE,
          },
        },
        amount: { $sum: '$totals.total' },
      },
    },
    { $project: { _id: 0, date: '$_id', amount: 1 } },
    { $sort: { date: 1 } },
  ];
}

export function buildRecentOrdersPipeline(scope: RecentOrderScope): mongoose.PipelineStage[] {
  const match = 'storeId' in scope
    ? { storeId: new mongoose.Types.ObjectId(scope.storeId) }
    : { customerId: new mongoose.Types.ObjectId(scope.customerId) };
  return [
    { $match: match },
    { $sort: { createdAt: -1, _id: -1 } },
    { $limit: RECENT_ORDER_LIMIT },
    {
      $project: {
        _id: 0,
        id: { $toString: '$_id' },
        orderNumber: 1,
        status: 1,
        paymentStatus: 1,
        total: '$totals.total',
        currency: '$totals.currency',
        createdAt: 1,
      },
    },
  ];
}

function sumRowTotal(rows: Array<{ total?: number }>): number {
  return rows[0]?.total ?? 0;
}

async function findPaidRevenue(storeId?: string): Promise<number> {
  const rows = await Order.aggregate<{ total: number }>(
    buildPaidRevenuePipeline(storeId),
  ).exec();
  return sumRowTotal(rows);
}

export const analyticsRepository: AnalyticsRepository = {
  async getAdminOverview(range) {
    const [
      totalUsers,
      totalCustomers,
      totalManagers,
      pendingManagers,
      totalStores,
      totalCategories,
      totalProducts,
      totalOrders,
      ordersByStatus,
      salesChart,
      paidRevenue,
    ] = await Promise.all([
      User.countDocuments({}).exec(),
      User.countDocuments({ role: 'customer' }).exec(),
      User.countDocuments({ role: 'manager' }).exec(),
      User.countDocuments({ role: 'manager', status: 'pending' }).exec(),
      Store.countDocuments({}).exec(),
      Category.countDocuments({}).exec(),
      Product.countDocuments({}).exec(),
      Order.countDocuments({}).exec(),
      Order.aggregate<OrderStatusCount>(buildOrdersByStatusPipeline()).exec(),
      Order.aggregate<SalesChartPoint>(buildSalesChartPipeline(range)).exec(),
      findPaidRevenue(),
    ]);

    return {
      summary: {
        totalUsers,
        totalCustomers,
        totalManagers,
        pendingManagers,
        totalStores,
        totalCategories,
        totalProducts,
        totalOrders,
        paidRevenue,
        currency: 'BDT',
      },
      ordersByStatus,
      salesChart,
    };
  },

  async getManagerOverview(storeId, range) {
    const storeObjectId = new mongoose.Types.ObjectId(storeId);
    const [
      totalProducts,
      lowStockProducts,
      totalOrders,
      pendingOrders,
      ordersByStatus,
      salesChart,
      paidRevenue,
      recentOrders,
    ] = await Promise.all([
      Product.countDocuments({ storeId: storeObjectId }).exec(),
      Product.countDocuments({
        storeId: storeObjectId,
        stock: { $lte: LOW_STOCK_THRESHOLD },
      }).exec(),
      Order.countDocuments({ storeId: storeObjectId }).exec(),
      Order.countDocuments({ storeId: storeObjectId, status: 'pending' }).exec(),
      Order.aggregate<OrderStatusCount>(buildOrdersByStatusPipeline(storeId)).exec(),
      Order.aggregate<SalesChartPoint>(buildSalesChartPipeline(range, storeId)).exec(),
      findPaidRevenue(storeId),
      Order.aggregate<RecentOrder>(buildRecentOrdersPipeline({ storeId })).exec(),
    ]);

    return {
      summary: {
        totalProducts,
        lowStockProducts,
        totalOrders,
        pendingOrders,
        paidRevenue,
        currency: 'BDT',
      },
      ordersByStatus,
      salesChart,
      recentOrders,
    };
  },

  async getCustomerOverview(customerId, range) {
    const customerObjectId = new mongoose.Types.ObjectId(customerId);
    const [
      totalOrders,
      pendingOrders,
      deliveredOrders,
      cancelledOrders,
      totalSpentRows,
      spendingChart,
      recentOrders,
    ] = await Promise.all([
      Order.countDocuments({ customerId: customerObjectId }).exec(),
      Order.countDocuments({ customerId: customerObjectId, status: 'pending' }).exec(),
      Order.countDocuments({ customerId: customerObjectId, status: 'delivered' }).exec(),
      Order.countDocuments({ customerId: customerObjectId, status: 'cancelled' }).exec(),
      Order.aggregate<{ total: number }>([
        { $match: { customerId: customerObjectId, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totals.total' } } },
        { $project: { _id: 0, total: 1 } },
      ]).exec(),
      Order.aggregate<CustomerSpendingPoint>(
        buildCustomerSpendingChartPipeline(customerId, range),
      ).exec(),
      Order.aggregate<RecentOrder>(buildRecentOrdersPipeline({ customerId })).exec(),
    ]);

    return {
      summary: {
        totalOrders,
        pendingOrders,
        deliveredOrders,
        cancelledOrders,
        totalSpent: sumRowTotal(totalSpentRows),
        currency: 'BDT',
      },
      spendingChart,
      recentOrders,
    };
  },
};

export function createAnalyticsService(
  repository: AnalyticsRepository = analyticsRepository,
  now: () => Date = () => new Date(),
): AnalyticsService {
  return {
    getAdminOverview() {
      return repository.getAdminOverview(getLast30DaysDhakaRange(now()));
    },
    getManagerOverview(storeId) {
      return repository.getManagerOverview(storeId, getLast30DaysDhakaRange(now()));
    },
    getCustomerOverview(customerId) {
      return repository.getCustomerOverview(customerId, getLast30DaysDhakaRange(now()));
    },
  };
}
