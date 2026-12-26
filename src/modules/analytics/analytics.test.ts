import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type { OrderStatus, PaymentStatus } from '../order/order.model.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';
import type {
  AdminOverview,
  AnalyticsRepository,
  CustomerOverview,
  ManagerOverview,
  OverviewDateRange,
} from './analytics.service.js';
import {
  buildCustomerSpendingChartPipeline,
  buildOrdersByStatusPipeline,
  buildPaidRevenuePipeline,
  buildRecentOrdersPipeline,
  buildSalesChartPipeline,
  getLast30DaysDhakaRange,
} from './analytics.service.js';

const adminId = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const managerOneId = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const managerTwoId = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const customerOneId = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const customerTwoId = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const storeOneId = '111111111111111111111111';
const storeTwoId = '222222222222222222222222';
const productOneId = '333333333333333333333331';
const orderOneId = '444444444444444444444441';
const orderTwoId = '444444444444444444444442';
const orderThreeId = '444444444444444444444443';
const orderFourId = '444444444444444444444444';

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let repository: FakeAnalyticsRepository;

interface FakeOrder {
  id: string;
  orderNumber: string;
  customerId: string;
  storeId: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  total: number;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeProduct {
  id: string;
  storeId: string;
  stock: number;
}

function dateKey(date: Date): string {
  return new Date(date.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function cloneOrder(order: FakeOrder): FakeOrder {
  return {
    ...order,
    createdAt: new Date(order.createdAt),
    updatedAt: new Date(order.updatedAt),
  };
}

class FakeAnalyticsRepository implements AnalyticsRepository {
  orders: FakeOrder[] = [];
  products: FakeProduct[] = [];
  adminCounts = {
    totalUsers: 0,
    totalCustomers: 0,
    totalManagers: 0,
    pendingManagers: 0,
    totalStores: 0,
    totalCategories: 0,
  };
  lastRange: OverviewDateRange | null = null;
  lastManagerStoreId: string | null = null;
  lastCustomerId: string | null = null;

  reset(): void {
    this.orders = [];
    this.products = [];
    this.adminCounts = {
      totalUsers: 0,
      totalCustomers: 0,
      totalManagers: 0,
      pendingManagers: 0,
      totalStores: 0,
      totalCategories: 0,
    };
    this.lastRange = null;
    this.lastManagerStoreId = null;
    this.lastCustomerId = null;
  }

  seed(): void {
    const base = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    this.adminCounts = {
      totalUsers: 12,
      totalCustomers: 7,
      totalManagers: 4,
      pendingManagers: 1,
      totalStores: 2,
      totalCategories: 3,
    };
    this.products = [
      { id: productOneId, storeId: storeOneId, stock: 5 },
      { id: '333333333333333333333332', storeId: storeOneId, stock: 6 },
      { id: '333333333333333333333333', storeId: storeOneId, stock: 0 },
      { id: '333333333333333333333334', storeId: storeTwoId, stock: 3 },
      { id: '333333333333333333333335', storeId: storeTwoId, stock: 5 },
    ];
    this.orders = [
      {
        id: orderOneId,
        orderNumber: 'GB-2026-0001',
        customerId: customerOneId,
        storeId: storeOneId,
        status: 'pending',
        paymentStatus: 'unpaid',
        total: 10000,
        createdAt: new Date(base.getTime() + 60_000),
        updatedAt: new Date(base.getTime() + 60_000),
      },
      {
        id: orderTwoId,
        orderNumber: 'GB-2026-0002',
        customerId: customerOneId,
        storeId: storeOneId,
        status: 'delivered',
        paymentStatus: 'paid',
        total: 20000,
        createdAt: new Date(base.getTime() + 120_000),
        updatedAt: new Date(base.getTime() + 120_000),
      },
      {
        id: orderThreeId,
        orderNumber: 'GB-2026-0003',
        customerId: customerTwoId,
        storeId: storeTwoId,
        status: 'delivered',
        paymentStatus: 'paid',
        total: 30000,
        createdAt: new Date(base.getTime() + 180_000),
        updatedAt: new Date(base.getTime() + 180_000),
      },
      {
        id: orderFourId,
        orderNumber: 'GB-2026-0004',
        customerId: customerTwoId,
        storeId: storeOneId,
        status: 'cancelled',
        paymentStatus: 'unpaid',
        total: 5000,
        createdAt: new Date(base.getTime() + 240_000),
        updatedAt: new Date(base.getTime() + 240_000),
      },
    ];
  }

  private statusCounts(orders: FakeOrder[]) {
    const counts = new Map<OrderStatus, number>();
    for (const order of orders) {
      counts.set(order.status, (counts.get(order.status) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([status, count]) => ({ status, count }));
  }

  private salesChart(orders: FakeOrder[], range: OverviewDateRange) {
    const groups = new Map<string, { orderCount: number; revenue: number }>();
    for (const order of orders) {
      if (order.createdAt < range.start || order.createdAt >= range.end) continue;
      const key = dateKey(order.createdAt);
      const point = groups.get(key) ?? { orderCount: 0, revenue: 0 };
      point.orderCount += 1;
      if (order.paymentStatus === 'paid') point.revenue += order.total;
      groups.set(key, point);
    }
    return [...groups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, point]) => ({ date, ...point }));
  }

  private recentOrders(orders: FakeOrder[]) {
    return [...orders]
      .sort((left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.localeCompare(left.id))
      .slice(0, 5)
      .map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        total: order.total,
        currency: 'BDT' as const,
        createdAt: new Date(order.createdAt),
      }));
  }

  private paidRevenue(orders: FakeOrder[]): number {
    return orders
      .filter((order) => order.paymentStatus === 'paid')
      .reduce((sum, order) => sum + order.total, 0);
  }

  async getAdminOverview(range: OverviewDateRange): Promise<AdminOverview> {
    this.lastRange = range;
    const orders = this.orders.map(cloneOrder);
    return {
      summary: {
        ...this.adminCounts,
        totalProducts: this.products.length,
        totalOrders: orders.length,
        paidRevenue: this.paidRevenue(orders),
        currency: 'BDT',
      },
      ordersByStatus: this.statusCounts(orders),
      salesChart: this.salesChart(orders, range),
    };
  }

  async getManagerOverview(
    storeId: string,
    range: OverviewDateRange,
  ): Promise<ManagerOverview> {
    this.lastManagerStoreId = storeId;
    this.lastRange = range;
    const products = this.products.filter((product) => product.storeId === storeId);
    const orders = this.orders
      .filter((order) => order.storeId === storeId)
      .map(cloneOrder);
    return {
      summary: {
        totalProducts: products.length,
        lowStockProducts: products.filter((product) => product.stock <= 5).length,
        totalOrders: orders.length,
        pendingOrders: orders.filter((order) => order.status === 'pending').length,
        paidRevenue: this.paidRevenue(orders),
        currency: 'BDT',
      },
      ordersByStatus: this.statusCounts(orders),
      salesChart: this.salesChart(orders, range),
      recentOrders: this.recentOrders(orders),
    };
  }

  async getCustomerOverview(
    customerId: string,
    range: OverviewDateRange,
  ): Promise<CustomerOverview> {
    this.lastCustomerId = customerId;
    this.lastRange = range;
    const orders = this.orders
      .filter((order) => order.customerId === customerId)
      .map(cloneOrder);
    const groups = new Map<string, number>();
    for (const order of orders) {
      if (
        order.paymentStatus !== 'paid' ||
        order.createdAt < range.start ||
        order.createdAt >= range.end
      ) {
        continue;
      }
      const key = dateKey(order.createdAt);
      groups.set(key, (groups.get(key) ?? 0) + order.total);
    }
    return {
      summary: {
        totalOrders: orders.length,
        pendingOrders: orders.filter((order) => order.status === 'pending').length,
        deliveredOrders: orders.filter((order) => order.status === 'delivered').length,
        cancelledOrders: orders.filter((order) => order.status === 'cancelled').length,
        totalSpent: this.paidRevenue(orders),
        currency: 'BDT',
      },
      spendingChart: [...groups.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, amount]) => ({ date, amount })),
      recentOrders: this.recentOrders(orders),
    };
  }
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'analytics-test-key' })
    .setIssuer(authBaseUrl)
    .setAudience(authBaseUrl)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(privateKey);
}

async function request(
  path: string,
  subject?: string,
  options: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (subject) {
    headers.set('authorization', `Bearer ${await createToken(subject)}`);
  }
  return fetch(`${baseUrl}${path}`, { ...options, headers });
}

before(async () => {
  repository = new FakeAnalyticsRepository();
  repository.reset();
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'analytics-test-key';
  publicJwk.alg = 'EdDSA';
  publicJwk.use = 'sig';

  const jwksApp = express();
  jwksApp.get('/api/auth/jwks', (_req, res) => res.json({ keys: [publicJwk] }));
  authServer = await new Promise<Server>((resolve) => {
    const listeningServer = jwksApp.listen(0, () => resolve(listeningServer));
  });
  const authAddress = authServer.address();
  if (!authAddress || typeof authAddress === 'string') {
    throw new Error('JWKS test server did not bind to a TCP address.');
  }
  authBaseUrl = `http://127.0.0.1:${authAddress.port}`;

  users = new Map([
    ['identity-admin', {
      id: adminId,
      email: 'admin@example.invalid',
      role: 'admin',
      status: 'active',
    }],
    ['identity-manager-one', {
      id: managerOneId,
      email: 'manager-one@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: storeOneId,
    }],
    ['identity-manager-two', {
      id: managerTwoId,
      email: 'manager-two@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: storeTwoId,
    }],
    ['identity-unassigned-manager', {
      id: 'aaaaaaaaaaaaaaaaaaaaaaa6',
      email: 'unassigned-manager@example.invalid',
      role: 'manager',
      status: 'active',
    }],
    ['identity-customer-one', {
      id: customerOneId,
      email: 'customer-one@example.invalid',
      role: 'customer',
      status: 'active',
    }],
    ['identity-customer-two', {
      id: customerTwoId,
      email: 'customer-two@example.invalid',
      role: 'customer',
      status: 'active',
    }],
  ]);

  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    analyticsRepository: repository,
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Analytics test server did not bind to a TCP address.');
  }
  baseUrl = `http://127.0.0.1:${apiAddress.port}`;
});

after(async () => {
  for (const server of [apiServer, authServer]) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
});

test('overview pipelines use Asia/Dhaka 30-day ranges and role scopes', () => {
  const range = getLast30DaysDhakaRange(new Date('2026-12-25T18:30:00.000Z'));
  assert.equal(range.start.toISOString(), '2026-11-26T18:00:00.000Z');
  assert.equal(range.end.toISOString(), '2026-12-26T18:00:00.000Z');
  assert.equal(range.end.getTime() - range.start.getTime(), 30 * 24 * 60 * 60 * 1000);

  const adminSales = buildSalesChartPipeline(range);
  const adminSalesMatch = adminSales[0] as { $match: Record<string, unknown> };
  assert.equal('storeId' in adminSalesMatch.$match, false);
  assert.deepEqual(adminSalesMatch.$match.createdAt, {
    $gte: range.start,
    $lt: range.end,
  });
  const salesGroup = adminSales.find((stage) => '$group' in stage) as {
    $group: { _id: { $dateToString: { timezone: string } } };
  };
  assert.equal(salesGroup.$group._id.$dateToString.timezone, 'Asia/Dhaka');

  const managerSales = buildSalesChartPipeline(range, storeOneId);
  const managerSalesMatch = managerSales[0] as { $match: Record<string, unknown> };
  assert.equal(
    (managerSalesMatch.$match.storeId as mongoose.Types.ObjectId).toString(),
    storeOneId,
  );

  const statusPipeline = buildOrdersByStatusPipeline(storeOneId);
  const statusMatch = statusPipeline[0] as { $match: Record<string, unknown> };
  assert.equal(
    (statusMatch.$match.storeId as mongoose.Types.ObjectId).toString(),
    storeOneId,
  );

  const revenuePipeline = buildPaidRevenuePipeline(storeOneId);
  const revenueMatch = revenuePipeline[0] as { $match: Record<string, unknown> };
  assert.equal(
    (revenueMatch.$match.storeId as mongoose.Types.ObjectId).toString(),
    storeOneId,
  );
  assert.equal(revenueMatch.$match.paymentStatus, 'paid');

  const managerRecent = buildRecentOrdersPipeline({ storeId: storeOneId });
  const managerRecentMatch = managerRecent[0] as { $match: Record<string, unknown> };
  assert.equal(
    (managerRecentMatch.$match.storeId as mongoose.Types.ObjectId).toString(),
    storeOneId,
  );

  const customerRecent = buildRecentOrdersPipeline({ customerId: customerOneId });
  const customerRecentMatch = customerRecent[0] as { $match: Record<string, unknown> };
  assert.equal(
    (customerRecentMatch.$match.customerId as mongoose.Types.ObjectId).toString(),
    customerOneId,
  );

  const spendingPipeline = buildCustomerSpendingChartPipeline(customerOneId, range);
  const spendingMatch = spendingPipeline[0] as { $match: Record<string, unknown> };
  assert.equal(
    (spendingMatch.$match.customerId as mongoose.Types.ObjectId).toString(),
    customerOneId,
  );
  assert.equal(spendingMatch.$match.paymentStatus, 'paid');
  assert.deepEqual(spendingMatch.$match.createdAt, {
    $gte: range.start,
    $lt: range.end,
  });
});

test('overview endpoints return zeroed summaries and empty charts for empty datasets', async () => {
  repository.reset();

  const adminResponse = await request('/api/v1/admin/overview', 'identity-admin');
  assert.equal(adminResponse.status, 200);
  assert.deepEqual(await adminResponse.json(), {
    success: true,
    data: {
      summary: {
        totalUsers: 0,
        totalCustomers: 0,
        totalManagers: 0,
        pendingManagers: 0,
        totalStores: 0,
        totalCategories: 0,
        totalProducts: 0,
        totalOrders: 0,
        paidRevenue: 0,
        currency: 'BDT',
      },
      ordersByStatus: [],
      salesChart: [],
    },
  });

  const managerResponse = await request('/api/v1/manager/overview', 'identity-manager-one');
  assert.equal(managerResponse.status, 200);
  assert.deepEqual(await managerResponse.json(), {
    success: true,
    data: {
      summary: {
        totalProducts: 0,
        lowStockProducts: 0,
        totalOrders: 0,
        pendingOrders: 0,
        paidRevenue: 0,
        currency: 'BDT',
      },
      ordersByStatus: [],
      salesChart: [],
      recentOrders: [],
    },
  });

  const customerResponse = await request(
    '/api/v1/customer/overview',
    'identity-customer-one',
  );
  assert.equal(customerResponse.status, 200);
  assert.deepEqual(await customerResponse.json(), {
    success: true,
    data: {
      summary: {
        totalOrders: 0,
        pendingOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        totalSpent: 0,
        currency: 'BDT',
      },
      spendingChart: [],
      recentOrders: [],
    },
  });

  assert.ok(repository.lastRange);
  assert.ok(repository.lastRange.start < repository.lastRange.end);
});

test('overview endpoints enforce coarse and manager store authorization', async () => {
  repository.reset();

  assert.equal((await request('/api/v1/customer/overview')).status, 401);
  assert.equal((await request('/api/v1/admin/overview', 'identity-customer-one')).status, 403);
  assert.equal((await request('/api/v1/manager/overview', 'identity-admin')).status, 403);
  assert.equal((await request('/api/v1/customer/overview', 'identity-manager-one')).status, 403);

  const unassignedResponse = await request(
    '/api/v1/manager/overview',
    'identity-unassigned-manager',
  );
  assert.equal(unassignedResponse.status, 403);
  assert.equal((await unassignedResponse.json()).error.code, 'MANAGER_STORE_NOT_ASSIGNED');
});

test('manager and customer overviews isolate data by store and customer', async () => {
  repository.reset();
  repository.seed();

  const adminResponse = await request('/api/v1/admin/overview', 'identity-admin');
  const adminBody = await adminResponse.json();
  assert.equal(adminResponse.status, 200);
  assert.equal(adminBody.data.summary.totalProducts, 5);
  assert.equal(adminBody.data.summary.totalOrders, 4);
  assert.equal(adminBody.data.summary.paidRevenue, 50000);
  assert.deepEqual(
    adminBody.data.ordersByStatus,
    [
      { status: 'cancelled', count: 1 },
      { status: 'delivered', count: 2 },
      { status: 'pending', count: 1 },
    ],
  );

  const managerOneResponse = await request('/api/v1/manager/overview', 'identity-manager-one');
  const managerOne = await managerOneResponse.json();
  assert.equal(managerOneResponse.status, 200);
  assert.deepEqual(managerOne.data.summary, {
    totalProducts: 3,
    lowStockProducts: 2,
    totalOrders: 3,
    pendingOrders: 1,
    paidRevenue: 20000,
    currency: 'BDT',
  });
  assert.deepEqual(managerOne.data.ordersByStatus, [
    { status: 'cancelled', count: 1 },
    { status: 'delivered', count: 1 },
    { status: 'pending', count: 1 },
  ]);
  assert.equal(managerOne.data.salesChart.length, 1);
  assert.equal(managerOne.data.salesChart[0].orderCount, 3);
  assert.equal(managerOne.data.salesChart[0].revenue, 20000);
  assert.deepEqual(
    managerOne.data.recentOrders.map((order: { id: string }) => order.id),
    [orderFourId, orderTwoId, orderOneId],
  );
  assert.equal(repository.lastManagerStoreId, storeOneId);

  const managerTwoResponse = await request('/api/v1/manager/overview', 'identity-manager-two');
  const managerTwo = await managerTwoResponse.json();
  assert.equal(managerTwoResponse.status, 200);
  assert.deepEqual(managerTwo.data.summary, {
    totalProducts: 2,
    lowStockProducts: 2,
    totalOrders: 1,
    pendingOrders: 0,
    paidRevenue: 30000,
    currency: 'BDT',
  });
  assert.deepEqual(managerTwo.data.ordersByStatus, [
    { status: 'delivered', count: 1 },
  ]);
  assert.deepEqual(
    managerTwo.data.recentOrders.map((order: { id: string }) => order.id),
    [orderThreeId],
  );
  assert.equal(repository.lastManagerStoreId, storeTwoId);

  const customerOneResponse = await request(
    '/api/v1/customer/overview',
    'identity-customer-one',
  );
  const customerOne = await customerOneResponse.json();
  assert.equal(customerOneResponse.status, 200);
  assert.deepEqual(customerOne.data.summary, {
    totalOrders: 2,
    pendingOrders: 1,
    deliveredOrders: 1,
    cancelledOrders: 0,
    totalSpent: 20000,
    currency: 'BDT',
  });
  assert.equal(customerOne.data.spendingChart.length, 1);
  assert.equal(customerOne.data.spendingChart[0].amount, 20000);
  assert.deepEqual(
    customerOne.data.recentOrders.map((order: { id: string }) => order.id),
    [orderTwoId, orderOneId],
  );
  assert.equal(repository.lastCustomerId, customerOneId);

  const customerTwoResponse = await request(
    '/api/v1/customer/overview',
    'identity-customer-two',
  );
  const customerTwo = await customerTwoResponse.json();
  assert.equal(customerTwoResponse.status, 200);
  assert.deepEqual(customerTwo.data.summary, {
    totalOrders: 2,
    pendingOrders: 0,
    deliveredOrders: 1,
    cancelledOrders: 1,
    totalSpent: 30000,
    currency: 'BDT',
  });
  assert.equal(customerTwo.data.spendingChart[0].amount, 30000);
  assert.deepEqual(
    customerTwo.data.recentOrders.map((order: { id: string }) => order.id),
    [orderFourId, orderThreeId],
  );
  assert.equal(repository.lastCustomerId, customerTwoId);
});

test('dashboard overviews ignore client-supplied store and customer identifiers', async () => {
  repository.reset();
  repository.seed();

  const managerResponse = await request(
    `/api/v1/manager/overview?storeId=${storeTwoId}`,
    'identity-manager-one',
  );
  assert.equal(managerResponse.status, 200);
  assert.equal(repository.lastManagerStoreId, storeOneId);
  assert.equal((await managerResponse.json()).data.summary.totalProducts, 3);

  const customerResponse = await request(
    `/api/v1/customer/overview?customerId=${customerTwoId}`,
    'identity-customer-one',
  );
  assert.equal(customerResponse.status, 200);
  assert.equal(repository.lastCustomerId, customerOneId);
  assert.equal((await customerResponse.json()).data.summary.totalOrders, 2);
});
