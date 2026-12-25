import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';
import { Cart } from './cart.model.js';
import type { CartCatalog, CartProduct, CartStorage, StoredCartItem } from './cart.service.js';
import { buildCartCatalogPipeline, createCartService } from './cart.service.js';

const customerOneId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const customerTwoId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const activeProductId = 'cccccccccccccccccccccccc';
const otherStoreProductId = 'dddddddddddddddddddddddd';
const inactiveProductId = 'eeeeeeeeeeeeeeeeeeeeeeee';
const inactiveStoreProductId = 'ffffffffffffffffffffffff';
const inactiveCategoryProductId = '111111111111111111111111';
const outOfStockProductId = '222222222222222222222222';
const overflowProductId = '555555555555555555555555';
const activeStoreId = '333333333333333333333333';
const otherStoreId = '444444444444444444444444';

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let carts: Map<string, StoredCartItem[]>;
let products: Map<string, CartProduct>;

function makeProduct(
  id: string,
  storeId = activeStoreId,
  overrides: Partial<CartProduct> = {},
): CartProduct {
  return {
    id,
    storeId,
    name: `Product ${id.slice(0, 4)}`,
    imageUrl: 'https://images.example.invalid/product.jpg',
    unit: 'kg',
    price: 2500,
    discountPrice: 2000,
    stock: 5,
    isActive: true,
    storeActive: true,
    categoryActive: true,
    ...overrides,
  };
}

function resetFixtures(): void {
  carts = new Map();
  products = new Map([
    [activeProductId, makeProduct(activeProductId)],
    [otherStoreProductId, makeProduct(otherStoreProductId, otherStoreId)],
    [inactiveProductId, makeProduct(inactiveProductId, activeStoreId, { isActive: false })],
    [inactiveStoreProductId, makeProduct(inactiveStoreProductId, activeStoreId, {
      storeActive: false,
    })],
    [inactiveCategoryProductId, makeProduct(inactiveCategoryProductId, activeStoreId, {
      categoryActive: false,
    })],
    [outOfStockProductId, makeProduct(outOfStockProductId, activeStoreId, { stock: 0 })],
    [overflowProductId, makeProduct(overflowProductId, activeStoreId, {
      price: Number.MAX_SAFE_INTEGER,
      discountPrice: null,
      stock: Number.MAX_SAFE_INTEGER,
    })],
  ]);
}

function createTestStorage(): CartStorage {
  return {
    async findByCustomer(customerId) {
      const items = carts.get(customerId);
      return items ? items.map((item) => ({ ...item })) : null;
    },
    async save(customerId, items) {
      carts.set(customerId, items.map((item) => ({ ...item })));
    },
    async clear(customerId) {
      carts.delete(customerId);
    },
  };
}

function createTestCatalog(): CartCatalog {
  return {
    async findByIds(ids) {
      return ids.flatMap((id) => {
        const product = products.get(id);
        return product ? [{ ...product }] : [];
      });
    },
  };
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'cart-test-key' })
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

function putItem(productId: string, quantity: unknown): RequestInit {
  return {
    method: 'PUT',
    body: JSON.stringify({ productId, quantity }),
  };
}

before(async () => {
  resetFixtures();
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'cart-test-key';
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
    ['identity-manager', {
      id: '555555555555555555555555',
      email: 'manager@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: activeStoreId,
    }],
  ]);
  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    cartService: createCartService(createTestStorage(), createTestCatalog()),
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Cart API test server did not bind to a TCP address.');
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

test('cart schema stores only product references and bounded quantities per customer', async () => {
  const indexes = Cart.schema.indexes();
  assert.ok(indexes.some(([keys, options]) =>
    keys.customerId === 1 && options.unique === true));
  const cart = new Cart({
    customerId: new mongoose.Types.ObjectId(customerOneId),
    items: [{ productId: new mongoose.Types.ObjectId(activeProductId), quantity: 2 }],
  });
  await cart.validate();
  const item = cart.items[0].toObject();
  assert.deepEqual(Object.keys(item).sort(), ['productId', 'quantity']);

  const invalidCart = new Cart({
    customerId: new mongoose.Types.ObjectId(customerOneId),
    items: [{ productId: new mongoose.Types.ObjectId(activeProductId), quantity: 0 }],
  });
  await assert.rejects(invalidCart.validate());
});

test('cart catalogue query loads store/category state for availability filtering', () => {
  const pipeline = buildCartCatalogPipeline([activeProductId]);
  const storeLookup = pipeline.find((stage) =>
    '$lookup' in stage && stage.$lookup.as === '_cartStore');
  const categoryLookup = pipeline.find((stage) =>
    '$lookup' in stage && stage.$lookup.as === '_cartCategory');
  const projection = pipeline.find((stage) => '$project' in stage);

  assert.ok(storeLookup && '$lookup' in storeLookup);
  assert.equal(storeLookup.$lookup.from, 'stores');
  assert.ok(categoryLookup && '$lookup' in categoryLookup);
  assert.equal(categoryLookup.$lookup.from, 'categories');
  assert.ok(projection && '$project' in projection);
  assert.deepEqual(projection.$project.storeActive, {
    $in: ['active', '$_cartStore.status'],
  });
  assert.deepEqual(projection.$project.categoryActive, {
    $in: [true, '$_cartCategory.isActive'],
  });
});

test('PUT sets quantity and GET recalculates current price and integer totals', async () => {
  resetFixtures();
  const setResponse = await request('/api/v1/cart/items', 'identity-customer-one', {
    ...putItem(activeProductId, 2),
  });
  const setBody = await setResponse.json();
  assert.equal(setResponse.status, 200);
  assert.equal(setBody.data.totalQuantity, 2);
  assert.deepEqual(setBody.data.totals, {
    subtotal: 5000,
    discount: 1000,
    total: 4000,
    currency: 'BDT',
  });
  assert.deepEqual(carts.get(customerOneId), [{ productId: activeProductId, quantity: 2 }]);

  const overwriteResponse = await request('/api/v1/cart/items', 'identity-customer-one', {
    ...putItem(activeProductId, 1),
  });
  assert.equal(overwriteResponse.status, 200);
  assert.equal((await overwriteResponse.json()).data.totalQuantity, 1);
  await request('/api/v1/cart/items', 'identity-customer-one', putItem(activeProductId, 2));

  products.set(activeProductId, makeProduct(activeProductId, activeStoreId, {
    price: 3000,
    discountPrice: null,
  }));
  const getResponse = await request('/api/v1/cart');
  const getBody = await getResponse.json();
  assert.equal(getResponse.status, 200);
  assert.deepEqual(getBody.data.items, [{
    productId: activeProductId,
    name: `Product ${activeProductId.slice(0, 4)}`,
    imageUrl: 'https://images.example.invalid/product.jpg',
    unit: 'kg',
    quantity: 2,
    unitPrice: 3000,
    discount: 0,
    lineTotal: 6000,
  }]);
  assert.equal(getBody.data.totalQuantity, 2);
  assert.deepEqual(getBody.data.totals, {
    subtotal: 6000,
    discount: 0,
    total: 6000,
    currency: 'BDT',
  });
});

test('cart quantity rejects invalid bounds and quantities above current stock', async () => {
  resetFixtures();
  for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2']) {
    const response = await request(
      '/api/v1/cart/items',
      'identity-customer-one',
      putItem(activeProductId, quantity),
    );
    assert.equal(response.status, 400, String(quantity));
    assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
  }

  const atStockResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(activeProductId, 5),
  );
  assert.equal(atStockResponse.status, 200);
  assert.equal((await atStockResponse.json()).data.totalQuantity, 5);

  const tooManyResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(activeProductId, 6),
  );
  assert.equal(tooManyResponse.status, 422);
  assert.equal((await tooManyResponse.json()).error.code, 'INSUFFICIENT_STOCK');

  const noStockResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(outOfStockProductId, 1),
  );
  assert.equal(noStockResponse.status, 422);
  assert.equal((await noStockResponse.json()).error.code, 'INSUFFICIENT_STOCK');

  const overflowResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(overflowProductId, 2),
  );
  assert.equal(overflowResponse.status, 422);
  assert.equal((await overflowResponse.json()).error.code, 'CART_TOTAL_OVERFLOW');
  assert.deepEqual(carts.get(customerOneId), [{
    productId: activeProductId,
    quantity: 5,
  }]);
});

test('cart mutations reject inactive products, stores, and categories', async () => {
  resetFixtures();
  for (const productId of [
    inactiveProductId,
    inactiveStoreProductId,
    inactiveCategoryProductId,
  ]) {
    const response = await request(
      '/api/v1/cart/items',
      'identity-customer-one',
      putItem(productId, 1),
    );
    assert.equal(response.status, 422, productId);
    assert.equal((await response.json()).error.code, 'PRODUCT_NOT_AVAILABLE');
  }
});

test('cart rejects products from a different store with a clear error', async () => {
  resetFixtures();
  const firstResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(activeProductId, 1),
  );
  assert.equal(firstResponse.status, 200);

  const crossStoreResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(otherStoreProductId, 1),
  );
  const body = await crossStoreResponse.json();
  assert.equal(crossStoreResponse.status, 422);
  assert.equal(body.error.code, 'CROSS_STORE_CART');
  assert.match(body.error.message, /only one store/i);
  assert.deepEqual(carts.get(customerOneId), [{ productId: activeProductId, quantity: 1 }]);
});

test('GET omits inactive catalogue relations and totals only visible items', async () => {
  resetFixtures();
  carts.set(customerOneId, [
    { productId: activeProductId, quantity: 2 },
    { productId: inactiveStoreProductId, quantity: 3 },
    { productId: inactiveCategoryProductId, quantity: 4 },
  ]);
  const response = await request('/api/v1/cart');
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body.data.items.map((item: { productId: string }) => item.productId), [
    activeProductId,
  ]);
  assert.equal(body.data.totalQuantity, 2);
  assert.deepEqual(body.data.totals, {
    subtotal: 5000,
    discount: 1000,
    total: 4000,
    currency: 'BDT',
  });
});

test('cart data is isolated by authenticated customer and supports item/cart deletion', async () => {
  resetFixtures();
  const setResponse = await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(activeProductId, 2),
  );
  assert.equal(setResponse.status, 200);

  const otherCustomerResponse = await request('/api/v1/cart', 'identity-customer-two');
  assert.deepEqual((await otherCustomerResponse.json()).data.items, []);

  const managerResponse = await request('/api/v1/cart', 'identity-manager');
  assert.equal(managerResponse.status, 403);

  const removeResponse = await request(
    `/api/v1/cart/items/${activeProductId}`,
    'identity-customer-one',
    { method: 'DELETE' },
  );
  assert.equal(removeResponse.status, 200);
  assert.deepEqual((await removeResponse.json()).data.items, []);

  await request(
    '/api/v1/cart/items',
    'identity-customer-one',
    putItem(activeProductId, 1),
  );
  const clearResponse = await request('/api/v1/cart', 'identity-customer-one', {
    method: 'DELETE',
  });
  assert.equal(clearResponse.status, 200);
  assert.deepEqual((await clearResponse.json()).data.items, []);
  assert.equal(carts.has(customerOneId), false);
});
