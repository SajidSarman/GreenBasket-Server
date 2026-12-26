import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';
import { Order } from './order.model.js';
import type {
  NewOrderRecord,
  OrderPage,
  OrderPageQuery,
  OrderProduct,
  OrderRepository,
  OrderResponse,
  OrderScope,
  OrderTransaction,
  StripeCancellationGuard,
} from './order.service.js';
import {
  DELIVERY_FEE_MINOR_UNITS,
  StripeSessionUnavailableError,
  buildOrderProductPipeline,
  createOrderService,
} from './order.service.js';

const customerOneId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const customerTwoId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const managerOneId = 'cccccccccccccccccccccccc';
const managerTwoId = 'dddddddddddddddddddddddd';
const adminId = 'eeeeeeeeeeeeeeeeeeeeeeee';
const storeOneId = '111111111111111111111111';
const storeTwoId = '222222222222222222222222';
const productOneId = '333333333333333333333333';
const productTwoId = '444444444444444444444444';
const otherStoreProductId = '555555555555555555555555';
const unavailableProductId = '666666666666666666666666';

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let database: FakeOrderRepository;
let stripeGuardCalls: string[];
let stripeGuardBehavior: (orderId: string) => Promise<'expired' | 'paid'>;

function makeProduct(
  id: string,
  storeId = storeOneId,
  overrides: Partial<OrderProduct> = {},
): OrderProduct {
  return {
    id,
    storeId,
    categoryId: '777777777777777777777777',
    name: `Product ${id.slice(0, 4)}`,
    unit: 'kg',
    price: 2500,
    discountPrice: 2000,
    stock: 10,
    isActive: true,
    storeActive: true,
    categoryActive: true,
    ...overrides,
  };
}

class FakeOrderRepository implements OrderRepository {
  carts = new Map<string, Array<{ productId: string; quantity: number }>>();
  products = new Map<string, OrderProduct>();
  orders = new Map<string, OrderResponse>();
  nextOrderId = 1;

  reset(): void {
    this.carts = new Map();
    this.products = new Map([
      [productOneId, makeProduct(productOneId)],
      [productTwoId, makeProduct(productTwoId, storeOneId, {
        name: 'Carrots',
        price: 1000,
        discountPrice: null,
        stock: 20,
      })],
      [otherStoreProductId, makeProduct(otherStoreProductId, storeTwoId)],
      [unavailableProductId, makeProduct(unavailableProductId, storeOneId, {
        categoryActive: false,
      })],
    ]);
    this.orders = new Map();
    this.nextOrderId = 1;
  }

  async withTransaction<T>(work: (transaction: OrderTransaction) => Promise<T>): Promise<T> {
    const carts = new Map([...this.carts].map(([key, items]) =>
      [key, items.map((item) => ({ ...item }))]));
    const products = new Map([...this.products].map(([key, product]) =>
      [key, { ...product }]));
    const orders = new Map([...this.orders].map(([key, order]) =>
      [key, cloneOrder(order)]));
    let nextOrderId = this.nextOrderId;
    const tx: OrderTransaction = {
      async findCart(customerId) {
        const items = carts.get(customerId);
        return items ? items.map((item) => ({ ...item })) : null;
      },
      async findProducts(ids) {
        return ids.flatMap((id) => {
          const product = products.get(id);
          return product ? [{ ...product }] : [];
        });
      },
      async reserveStock(productId, storeId, quantity) {
        const product = products.get(productId);
        if (
          !product ||
          product.storeId !== storeId ||
          !product.isActive ||
          product.stock < quantity
        ) {
          return false;
        }
        product.stock -= quantity;
        return true;
      },
      async createOrder(order: NewOrderRecord) {
        const orderId = nextOrderId.toString(16).padStart(24, '0');
        nextOrderId += 1;
        const createdAt = new Date('2026-12-23T00:00:00.000Z');
        const response: OrderResponse = {
          ...order,
          id: orderId,
          createdAt,
          updatedAt: createdAt,
          items: order.items.map((item) => ({ ...item })),
          deliveryDetails: { ...order.deliveryDetails },
          totals: { ...order.totals },
        };
        orders.set(orderId, response);
        return cloneOrder(response);
      },
      async clearCart(customerId) {
        return carts.delete(customerId);
      },
      async findCustomerOrder(id, customerId) {
        const order = orders.get(id);
        return order?.customerId === customerId ? cloneOrder(order) : null;
      },
      async findManagerOrder(id, storeId) {
        const order = orders.get(id);
        return order?.storeId === storeId ? cloneOrder(order) : null;
      },
      async updateStatus(
        id,
        scope: OrderScope,
        expectedStatus,
        expectedPaymentStatus,
        status,
        paymentStatus,
      ) {
        const order = orders.get(id);
        if (
          !order ||
          order.status !== expectedStatus ||
          (expectedPaymentStatus !== undefined &&
            order.paymentStatus !== expectedPaymentStatus) ||
          ('customerId' in scope
            ? order.customerId !== scope.customerId
            : order.storeId !== scope.storeId)
        ) {
          return null;
        }
        order.status = status;
        if (paymentStatus !== undefined) order.paymentStatus = paymentStatus;
        order.updatedAt = new Date(order.updatedAt.getTime() + 1000);
        return cloneOrder(order);
      },
      async restoreStock(items) {
        for (const item of items) {
          const product = products.get(item.productId);
          if (!product) throw new Error('Test product is missing.');
          product.stock += item.quantity;
        }
      },
    };

    const result = await work(tx);
    this.carts = carts;
    this.products = products;
    this.orders = orders;
    this.nextOrderId = nextOrderId;
    return result;
  }

  async listCustomerOrders(customerId: string, query: OrderPageQuery): Promise<OrderPage> {
    return this.page(
      [...this.orders.values()].filter((order) => order.customerId === customerId),
      query,
    );
  }

  async findCustomerOrder(id: string, customerId: string): Promise<OrderResponse | null> {
    const order = this.orders.get(id);
    return order?.customerId === customerId ? cloneOrder(order) : null;
  }

  async listManagerOrders(storeId: string, query: OrderPageQuery): Promise<OrderPage> {
    return this.page(
      [...this.orders.values()].filter((order) => order.storeId === storeId),
      query,
    );
  }

  async findManagerOrder(id: string, storeId: string): Promise<OrderResponse | null> {
    const order = this.orders.get(id);
    return order?.storeId === storeId ? cloneOrder(order) : null;
  }

  async listAdminOrders(query: OrderPageQuery): Promise<OrderPage> {
    return this.page([...this.orders.values()], query);
  }

  async findAdminOrder(id: string): Promise<OrderResponse | null> {
    const order = this.orders.get(id);
    return order ? cloneOrder(order) : null;
  }

  private page(orders: OrderResponse[], query: OrderPageQuery): OrderPage {
    orders.sort((left, right) =>
      right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
    const start = (query.page - 1) * query.limit;
    return {
      items: orders.slice(start, start + query.limit).map(cloneOrder),
      total: orders.length,
    };
  }
}

function cloneOrder(order: OrderResponse): OrderResponse {
  return {
    ...order,
    items: order.items.map((item) => ({ ...item })),
    deliveryDetails: { ...order.deliveryDetails },
    totals: { ...order.totals },
    createdAt: new Date(order.createdAt),
    updatedAt: new Date(order.updatedAt),
  };
}

function deliveryDetails() {
  return {
    recipientName: 'Customer One',
    phone: '+880123456789',
    address: '12 Grocery Road',
    city: 'Dhaka',
    area: 'Dhanmondi',
    notes: 'Call on arrival',
  };
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'order-test-key' })
    .setIssuer(authBaseUrl)
    .setAudience(authBaseUrl)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(privateKey);
}

async function request(
  path: string,
  subject = 'identity-customer-one',
  options: RequestInit = {},
): Promise<Response> {
  const token = await createToken(subject);
  const headers = new Headers(options.headers);
  headers.set('authorization', `Bearer ${token}`);
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  return fetch(`${baseUrl}${path}`, { ...options, headers });
}

function createOrderBody(
  paymentMethod: 'stripe' | 'cash_on_delivery' = 'cash_on_delivery',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { deliveryDetails: deliveryDetails(), paymentMethod, ...overrides };
}

before(async () => {
  database = new FakeOrderRepository();
  database.reset();
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'order-test-key';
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
    ['identity-admin', {
      id: adminId,
      email: 'admin@example.invalid',
      role: 'admin',
      status: 'active',
    }],
  ]);
  stripeGuardCalls = [];
  stripeGuardBehavior = async () => {
    throw new StripeSessionUnavailableError();
  };
  const stripeCancellation: StripeCancellationGuard = {
    expireOrderSession: async (orderId) => {
      stripeGuardCalls.push(orderId);
      return stripeGuardBehavior(orderId);
    },
  };
  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    orderService: createOrderService(database, { stripeCancellation }),
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Order API test server did not bind to a TCP address.');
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

test('order schema defines scoped indexes and order snapshot fields', async () => {
  const indexes = Order.schema.indexes();
  assert.ok(indexes.some(([keys, options]) =>
    keys.orderNumber === 1 && options.unique === true));
  assert.ok(indexes.some(([keys]) =>
    keys.customerId === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) =>
    keys.storeId === 1 && keys.createdAt === -1));

  const model = new Order({
    orderNumber: 'GB-EXAMPLE',
    customerId: customerOneId,
    storeId: storeOneId,
    items: [{
      productId: productOneId,
      productName: 'Fresh apples',
      unit: 'kg',
      quantity: 2,
      unitPrice: 2500,
      discount: 1000,
      lineTotal: 4000,
    }],
    deliveryDetails: deliveryDetails(),
    totals: {
      subtotal: 5000,
      discount: 1000,
      deliveryFee: DELIVERY_FEE_MINOR_UNITS,
      total: 10000,
      currency: 'BDT',
    },
    paymentMethod: 'stripe',
    paymentStatus: 'unpaid',
    status: 'pending',
  });
  await model.validate();
});

test('order product lookup reads active store/category state before reserving stock', () => {
  const pipeline = buildOrderProductPipeline([productOneId]);
  const storeLookup = pipeline.find((stage) =>
    '$lookup' in stage && stage.$lookup.as === '_orderStore');
  const categoryLookup = pipeline.find((stage) =>
    '$lookup' in stage && stage.$lookup.as === '_orderCategory');
  const projection = pipeline.find((stage) => '$project' in stage);

  assert.ok(storeLookup && '$lookup' in storeLookup);
  assert.equal(storeLookup.$lookup.from, 'stores');
  assert.ok(categoryLookup && '$lookup' in categoryLookup);
  assert.equal(categoryLookup.$lookup.from, 'categories');
  assert.ok(projection && '$project' in projection);
  assert.deepEqual(projection.$project.storeActive, {
    $in: ['active', '$_orderStore.status'],
  });
  assert.deepEqual(projection.$project.categoryActive, {
    $in: [true, '$_orderCategory.isActive'],
  });
});

test('order creation prices cart on server, reserves stock, snapshots items, and clears cart atomically', async () => {
  database.reset();
  database.carts.set(customerOneId, [
    { productId: productOneId, quantity: 2 },
    { productId: productTwoId, quantity: 1 },
  ]);

  const response = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('cash_on_delivery')),
  });
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.data.status, 'pending');
  assert.equal(body.data.paymentStatus, 'unpaid');
  assert.equal(body.data.paymentMethod, 'cash_on_delivery');
  assert.equal(body.data.storeId, storeOneId);
  assert.match(body.data.orderNumber, /^GB-\d{4}-[A-F0-9]{24}$/);
  assert.deepEqual(body.data.items, [
    {
      productId: productOneId,
      productName: `Product ${productOneId.slice(0, 4)}`,
      unit: 'kg',
      quantity: 2,
      unitPrice: 2500,
      discount: 1000,
      lineTotal: 4000,
    },
    {
      productId: productTwoId,
      productName: 'Carrots',
      unit: 'kg',
      quantity: 1,
      unitPrice: 1000,
      discount: 0,
      lineTotal: 1000,
    },
  ]);
  assert.deepEqual(body.data.totals, {
    subtotal: 6000,
    discount: 1000,
    deliveryFee: DELIVERY_FEE_MINOR_UNITS,
    total: 11000,
    currency: 'BDT',
  });
  assert.equal(database.products.get(productOneId)?.stock, 8);
  assert.equal(database.products.get(productTwoId)?.stock, 19);
  assert.equal(database.carts.has(customerOneId), false);
});

test('order creation rejects invalid payloads, empty carts, cross-store carts, and insufficient stock without partial writes', async () => {
  database.reset();
  const invalidBodyResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('cash_on_delivery', { total: 1 })),
  });
  assert.equal(invalidBodyResponse.status, 400);

  const emptyResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  assert.equal(emptyResponse.status, 422);
  assert.equal((await emptyResponse.json()).error.code, 'EMPTY_CART');

  database.carts.set(customerOneId, [
    { productId: productOneId, quantity: 1 },
    { productId: otherStoreProductId, quantity: 1 },
  ]);
  const mixedStoreResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  assert.equal(mixedStoreResponse.status, 422);
  assert.equal((await mixedStoreResponse.json()).error.code, 'CROSS_STORE_CART');
  assert.equal(database.products.get(productOneId)?.stock, 10);
  assert.equal(database.carts.get(customerOneId)?.length, 2);

  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 11 }]);
  const insufficientResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  assert.equal(insufficientResponse.status, 422);
  assert.equal((await insufficientResponse.json()).error.code, 'INSUFFICIENT_STOCK');
  assert.equal(database.products.get(productOneId)?.stock, 10);
  assert.equal(database.orders.size, 0);

  database.carts.set(customerOneId, [{ productId: unavailableProductId, quantity: 1 }]);
  const unavailableResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  assert.equal(unavailableResponse.status, 422);
  assert.equal((await unavailableResponse.json()).error.code, 'PRODUCT_NOT_AVAILABLE');
});

test('order total overflow fails before reserving stock or clearing the cart', async () => {
  database.reset();
  database.products.set(productOneId, makeProduct(productOneId, storeOneId, {
    price: Number.MAX_SAFE_INTEGER,
    discountPrice: null,
    stock: Number.MAX_SAFE_INTEGER,
  }));
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 2 }]);

  const response = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('cash_on_delivery')),
  });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'ORDER_TOTAL_OVERFLOW');
  assert.equal(database.products.get(productOneId)?.stock, Number.MAX_SAFE_INTEGER);
  assert.equal(database.orders.size, 0);
  assert.deepEqual(database.carts.get(customerOneId), [
    { productId: productOneId, quantity: 2 },
  ]);
});

test('order stock failure leaves every product and the cart unchanged', async () => {
  database.reset();
  database.products.set(productOneId, makeProduct(productOneId, storeOneId, { stock: 5 }));
  database.products.set(productTwoId, makeProduct(productTwoId, storeOneId, {
    price: 1000,
    discountPrice: null,
    stock: 1,
  }));
  database.carts.set(customerOneId, [
    { productId: productOneId, quantity: 3 },
    { productId: productTwoId, quantity: 2 },
  ]);

  const response = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('cash_on_delivery')),
  });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'INSUFFICIENT_STOCK');
  assert.equal(database.products.get(productOneId)?.stock, 5);
  assert.equal(database.products.get(productTwoId)?.stock, 1);
  assert.equal(database.orders.size, 0);
  assert.equal(database.carts.get(customerOneId)?.length, 2);
});

test('Stripe orders remain unpaid and cancellation failure preserves order and reserved stock', async () => {
  database.reset();
  stripeGuardCalls = [];
  stripeGuardBehavior = async () => {
    throw new StripeSessionUnavailableError();
  };
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 2 }]);
  const createResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('stripe')),
  });
  const order = (await createResponse.json()).data as OrderResponse;
  assert.equal(createResponse.status, 201);
  assert.equal(order.paymentStatus, 'unpaid');
  assert.equal(database.products.get(productOneId)?.stock, 8);

  const cancelResponse = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(cancelResponse.status, 503);
  assert.equal(
    (await cancelResponse.json()).error.code,
    'PAYMENT_SESSION_EXPIRATION_FAILED',
  );
  assert.equal(database.orders.get(order.id)?.status, 'pending');
  assert.equal(database.products.get(productOneId)?.stock, 8);

  const managerCancelResponse = await request(
    `/api/v1/manager/orders/${order.id}/status`,
    'identity-manager-one',
    { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) },
  );
  assert.equal(managerCancelResponse.status, 503);
  assert.equal(
    (await managerCancelResponse.json()).error.code,
    'PAYMENT_SESSION_EXPIRATION_FAILED',
  );
  assert.equal(database.orders.get(order.id)?.status, 'pending');
  assert.equal(database.products.get(productOneId)?.stock, 8);
  assert.deepEqual(stripeGuardCalls, [order.id, order.id]);
});

test('customer reads and cancellation enforce ownership and restore stock once', async () => {
  database.reset();
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 2 }]);
  const createResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  const order = (await createResponse.json()).data as OrderResponse;

  const otherListResponse = await request('/api/v1/orders', 'identity-customer-two');
  const otherListBody = await otherListResponse.json();
  assert.deepEqual(otherListBody.data, []);
  const otherDetailResponse = await request(
    `/api/v1/orders/${order.id}`,
    'identity-customer-two',
  );
  assert.equal(otherDetailResponse.status, 404);
  const otherCancelResponse = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-two',
    { method: 'PATCH' },
  );
  assert.equal(otherCancelResponse.status, 404);

  const cancelResponse = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(cancelResponse.status, 200);
  assert.equal((await cancelResponse.json()).data.status, 'cancelled');
  assert.equal(database.products.get(productOneId)?.stock, 10);

  const secondCancelResponse = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(secondCancelResponse.status, 422);
  assert.equal((await secondCancelResponse.json()).error.code, 'INVALID_ORDER_STATUS');
  assert.equal(database.products.get(productOneId)?.stock, 10);
});

test('manager order list is store-scoped and status changes allow only the next step', async () => {
  database.reset();
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 1 }]);
  const firstCreateResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  const firstOrder = (await firstCreateResponse.json()).data as OrderResponse;

  database.carts.set(customerTwoId, [{ productId: otherStoreProductId, quantity: 1 }]);
  const otherCreateResponse = await request('/api/v1/orders', 'identity-customer-two', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  const otherOrder = (await otherCreateResponse.json()).data as OrderResponse;

  const managerListResponse = await request(
    '/api/v1/manager/orders',
    'identity-manager-one',
  );
  const managerListBody = await managerListResponse.json();
  assert.equal(managerListResponse.status, 200);
  assert.deepEqual(managerListBody.data.map((item: OrderResponse) => item.id), [firstOrder.id]);
  assert.equal(managerListBody.meta.total, 1);

  const managerOtherStoreResponse = await request(
    `/api/v1/manager/orders/${otherOrder.id}/status`,
    'identity-manager-one',
    {
      method: 'PATCH',
      body: JSON.stringify({ status: 'confirmed' }),
    },
  );
  assert.equal(managerOtherStoreResponse.status, 404);

  const skippedStatusResponse = await request(
    `/api/v1/manager/orders/${firstOrder.id}/status`,
    'identity-manager-one',
    {
      method: 'PATCH',
      body: JSON.stringify({ status: 'processing' }),
    },
  );
  assert.equal(skippedStatusResponse.status, 422);
  assert.equal((await skippedStatusResponse.json()).error.code, 'INVALID_ORDER_STATUS');

  const confirmedResponse = await request(
    `/api/v1/manager/orders/${firstOrder.id}/status`,
    'identity-manager-one',
    {
      method: 'PATCH',
      body: JSON.stringify({ status: 'confirmed' }),
    },
  );
  assert.equal(confirmedResponse.status, 200);
  assert.equal((await confirmedResponse.json()).data.status, 'confirmed');

  for (const status of ['processing', 'ready_for_delivery']) {
    const response = await request(
      `/api/v1/manager/orders/${firstOrder.id}/status`,
      'identity-manager-one',
      { method: 'PATCH', body: JSON.stringify({ status }) },
    );
    assert.equal(response.status, 200, status);
  }
  const lateCancelResponse = await request(
    `/api/v1/manager/orders/${firstOrder.id}/status`,
    'identity-manager-one',
    { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) },
  );
  assert.equal(lateCancelResponse.status, 422);
  assert.equal((await lateCancelResponse.json()).error.code, 'INVALID_ORDER_STATUS');
  assert.equal(database.products.get(productOneId)?.stock, 9);

  for (const status of ['out_for_delivery', 'delivered']) {
    const response = await request(
      `/api/v1/manager/orders/${firstOrder.id}/status`,
      'identity-manager-one',
      { method: 'PATCH', body: JSON.stringify({ status }) },
    );
    assert.equal(response.status, 200, status);
  }
  assert.equal(database.orders.get(firstOrder.id)?.paymentStatus, 'paid');

  const paidCancelResponse = await request(
    `/api/v1/orders/${firstOrder.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(paidCancelResponse.status, 409);
  assert.equal((await paidCancelResponse.json()).error.code, 'ORDER_ALREADY_PAID');
});

test('role-visible order reads scope customers and managers while admins can read all orders', async () => {
  database.reset();
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 1 }]);
  const firstCreateResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  const firstOrder = (await firstCreateResponse.json()).data as OrderResponse;

  database.carts.set(customerTwoId, [{ productId: otherStoreProductId, quantity: 1 }]);
  const secondCreateResponse = await request('/api/v1/orders', 'identity-customer-two', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  const secondOrder = (await secondCreateResponse.json()).data as OrderResponse;

  const managerListResponse = await request('/api/v1/orders', 'identity-manager-one');
  const managerListBody = await managerListResponse.json();
  assert.equal(managerListResponse.status, 200);
  assert.deepEqual(managerListBody.data.map((item: OrderResponse) => item.id), [firstOrder.id]);
  assert.equal(managerListBody.meta.total, 1);

  const managerOwnDetailResponse = await request(
    `/api/v1/orders/${firstOrder.id}`,
    'identity-manager-one',
  );
  assert.equal(managerOwnDetailResponse.status, 200);
  const managerOtherDetailResponse = await request(
    `/api/v1/orders/${secondOrder.id}`,
    'identity-manager-one',
  );
  assert.equal(managerOtherDetailResponse.status, 404);

  const adminListResponse = await request('/api/v1/orders', 'identity-admin');
  const adminListBody = await adminListResponse.json();
  assert.equal(adminListResponse.status, 200);
  assert.equal(adminListBody.meta.total, 2);
  const adminDetailResponse = await request(
    `/api/v1/orders/${secondOrder.id}`,
    'identity-admin',
  );
  assert.equal(adminDetailResponse.status, 200);
  assert.equal((await adminDetailResponse.json()).data.id, secondOrder.id);
});

test('manager cancellation restores stock while Stripe cancellation is deferred', async () => {
  database.reset();
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 3 }]);
  const createResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  const order = (await createResponse.json()).data as OrderResponse;

  const cancelResponse = await request(
    `/api/v1/manager/orders/${order.id}/status`,
    'identity-manager-one',
    { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) },
  );
  assert.equal(cancelResponse.status, 200);
  assert.equal((await cancelResponse.json()).data.status, 'cancelled');
  assert.equal(database.products.get(productOneId)?.stock, 10);
});

test('order lists use bounded pagination and validate status/update request shapes', async () => {
  database.reset();
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 1 }]);
  await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });
  database.carts.set(customerOneId, [{ productId: productTwoId, quantity: 1 }]);
  await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody()),
  });

  const pagedResponse = await request('/api/v1/orders?page=1&limit=1');
  const pagedBody = await pagedResponse.json();
  assert.equal(pagedResponse.status, 200);
  assert.equal(pagedBody.data.length, 1);
  assert.deepEqual(pagedBody.meta, { page: 1, limit: 1, total: 2, totalPages: 2 });

  const invalidQueryResponse = await request('/api/v1/orders?limit=101');
  assert.equal(invalidQueryResponse.status, 400);

  const invalidStatusResponse = await request('/api/v1/manager/orders/333333333333333333333333/status', 'identity-manager-one', {
    method: 'PATCH',
    body: JSON.stringify({ status: 'delivered', paymentStatus: 'paid' }),
  });
  assert.equal(invalidStatusResponse.status, 400);
});

test('Stripe cancellation expires checkout before the transaction and restores stock once', async () => {
  database.reset();
  stripeGuardCalls = [];
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 2 }]);
  const createResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('stripe')),
  });
  const order = (await createResponse.json()).data as OrderResponse;
  assert.equal(database.products.get(productOneId)?.stock, 8);

  stripeGuardBehavior = async (orderId) => {
    assert.equal(orderId, order.id);
    assert.equal(database.orders.get(order.id)?.status, 'pending');
    assert.equal(database.products.get(productOneId)?.stock, 8);
    return 'expired';
  };

  const cancelResponse = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(cancelResponse.status, 200);
  assert.equal((await cancelResponse.json()).data.status, 'cancelled');
  assert.equal(database.products.get(productOneId)?.stock, 10);
  assert.deepEqual(stripeGuardCalls, [order.id]);

  const secondCancelResponse = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(secondCancelResponse.status, 422);
  assert.equal((await secondCancelResponse.json()).error.code, 'INVALID_ORDER_STATUS');
  assert.equal(database.products.get(productOneId)?.stock, 10);
  assert.deepEqual(stripeGuardCalls, [order.id]);
});

test('Stripe cancellation rejects completed or paid sessions without restoring stock', async () => {
  database.reset();
  stripeGuardCalls = [];
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 2 }]);
  const createResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('stripe')),
  });
  const order = (await createResponse.json()).data as OrderResponse;
  stripeGuardBehavior = async () => 'paid';

  const customerCancel = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(customerCancel.status, 409);
  assert.equal((await customerCancel.json()).error.code, 'ORDER_ALREADY_PAID');
  assert.equal(database.orders.get(order.id)?.status, 'pending');
  assert.equal(database.orders.get(order.id)?.paymentStatus, 'unpaid');
  assert.equal(database.products.get(productOneId)?.stock, 8);

  const managerCancel = await request(
    `/api/v1/manager/orders/${order.id}/status`,
    'identity-manager-one',
    { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) },
  );
  assert.equal(managerCancel.status, 409);
  assert.equal((await managerCancel.json()).error.code, 'ORDER_ALREADY_PAID');
  assert.equal(database.products.get(productOneId)?.stock, 8);
  assert.deepEqual(stripeGuardCalls, [order.id, order.id]);
});

test('Stripe cancellation returns retryable 503 on provider failure and skips provider for paid orders', async () => {
  database.reset();
  stripeGuardCalls = [];
  database.carts.set(customerOneId, [{ productId: productOneId, quantity: 2 }]);
  const createResponse = await request('/api/v1/orders', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify(createOrderBody('stripe')),
  });
  const order = (await createResponse.json()).data as OrderResponse;
  stripeGuardBehavior = async () => {
    throw new StripeSessionUnavailableError();
  };

  const failedExpiration = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(failedExpiration.status, 503);
  assert.equal(
    (await failedExpiration.json()).error.code,
    'PAYMENT_SESSION_EXPIRATION_FAILED',
  );
  assert.equal(database.orders.get(order.id)?.status, 'pending');
  assert.equal(database.products.get(productOneId)?.stock, 8);

  const storedOrder = database.orders.get(order.id);
  assert.ok(storedOrder);
  storedOrder.paymentStatus = 'paid';
  stripeGuardCalls = [];
  const paidCancel = await request(
    `/api/v1/orders/${order.id}/cancel`,
    'identity-customer-one',
    { method: 'PATCH' },
  );
  assert.equal(paidCancel.status, 409);
  assert.equal((await paidCancel.json()).error.code, 'ORDER_ALREADY_PAID');
  assert.equal(database.products.get(productOneId)?.stock, 8);
  assert.deepEqual(stripeGuardCalls, []);
});
