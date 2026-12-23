import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type { ProductDto, ProductRepository } from './product.service.js';
import {
  ManagerStoreUnavailableError,
  ProductCategoryUnavailableError,
  buildPublicDetailPipeline,
  buildPublicListPipeline,
} from './product.service.js';
import { Product } from './product.model.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';

const managerOneStoreId = '111111111111111111111111';
const managerTwoStoreId = '222222222222222222222222';
const activeCategoryId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const inactiveCategoryId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const ownProductId = 'cccccccccccccccccccccccc';
const otherProductId = 'dddddddddddddddddddddddd';
const inactiveProductId = 'eeeeeeeeeeeeeeeeeeeeeeee';

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let products: ProductDto[];
let productRepository: ProductRepository;

function makeProduct(
  id: string,
  storeId: string,
  categoryId: string,
  isActive = true,
): ProductDto {
  return {
    _id: id,
    storeId,
    categoryId,
    name: `Product ${id.slice(0, 4)}`,
    slug: `product-${id.slice(0, 4)}`,
    description: 'Fresh grocery product',
    imageUrl: 'https://images.example.invalid/product.jpg',
    unit: 'kg',
    price: 2500,
    discountPrice: 2000,
    stock: 12,
    isActive,
  };
}

function resetProducts(): void {
  products = [
    makeProduct(ownProductId, managerOneStoreId, activeCategoryId),
    makeProduct(otherProductId, managerTwoStoreId, activeCategoryId),
    makeProduct(inactiveProductId, managerOneStoreId, inactiveCategoryId, false),
  ];
  productRepository = {
    async listPublic(options) {
      const visible = products.filter((product) =>
        product.isActive &&
        product.categoryId === activeCategoryId &&
        (options.storeId === undefined || product.storeId === options.storeId) &&
        (options.categoryId === undefined || product.categoryId === options.categoryId));
      const start = (options.page - 1) * options.limit;
      return { items: visible.slice(start, start + options.limit), total: visible.length };
    },
    async findPublicById(id) {
      const product = products.find((item) =>
        item._id === id && item.isActive && item.categoryId === activeCategoryId);
      return product ?? null;
    },
    async listForManager(storeId, options) {
      const all = products.filter((product) => product.storeId === storeId);
      const start = (options.page - 1) * options.limit;
      return { items: all.slice(start, start + options.limit), total: all.length };
    },
    async createForManager(managerId, storeId, input) {
      if (
        (managerId === 'manager-one' && storeId !== managerOneStoreId) ||
        (managerId === 'manager-two' && storeId !== managerTwoStoreId)
      ) {
        throw new ManagerStoreUnavailableError();
      }
      if (input.categoryId === inactiveCategoryId) {
        throw new ProductCategoryUnavailableError();
      }
      const product: ProductDto = {
        _id: 'ffffffffffffffffffffffff',
        storeId,
        categoryId: input.categoryId,
        name: input.name,
        slug: input.slug,
        description: input.description,
        imageUrl: input.imageUrl,
        unit: input.unit,
        price: input.price,
        discountPrice: input.discountPrice ?? null,
        stock: input.stock,
        isActive: input.isActive ?? true,
      };
      products.push(product);
      return product;
    },
    async updateForManager(_managerId, storeId, id, input) {
      const index = products.findIndex((product) =>
        product._id === id && product.storeId === storeId);
      if (index < 0) return null;
      products[index] = { ...products[index], ...input };
      return products[index];
    },
    async deactivateForManager(_managerId, storeId, id) {
      const product = products.find((item) =>
        item._id === id && item.storeId === storeId);
      if (!product) return null;
      product.isActive = false;
      return product;
    },
  };
}

before(async () => {
  resetProducts();
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'product-test-key';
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
    ['identity-manager-one', {
      id: 'manager-one',
      role: 'manager',
      status: 'active',
      storeId: managerOneStoreId,
    }],
    ['identity-manager-two', {
      id: 'manager-two',
      role: 'manager',
      status: 'active',
      storeId: managerTwoStoreId,
    }],
    ['identity-customer', {
      id: 'customer-one',
      role: 'customer',
      status: 'active',
    }],
    ['identity-unassigned-manager', {
      id: 'unassigned-manager',
      role: 'manager',
      status: 'active',
    }],
  ]);
  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    productRepository,
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Product test server did not bind to a TCP address.');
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

async function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'product-test-key' })
    .setIssuer(authBaseUrl)
    .setAudience(authBaseUrl)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(privateKey);
}

function createProductBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    categoryId: activeCategoryId,
    name: 'Fresh Apples',
    slug: 'fresh-apples',
    description: 'Crisp red apples',
    imageUrl: 'https://images.example.invalid/apples.jpg',
    unit: 'kg',
    price: 2500,
    discountPrice: 2000,
    stock: 15,
    ...overrides,
  };
}

test('Product schema validates minor-unit prices, discounts, stock, and scoped slug indexes', async () => {
  const indexes = Product.schema.indexes();
  assert.ok(indexes.some(([keys, options]) =>
    keys.storeId === 1 && keys.slug === 1 && options.unique === true));
  assert.ok(indexes.some(([keys]) =>
    keys.isActive === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) =>
    keys.storeId === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) =>
    keys.categoryId === 1 && keys.isActive === 1 && keys.createdAt === -1));

  const validProduct = new Product({
    ...createProductBody(),
    storeId: new mongoose.Types.ObjectId(),
  });
  await validProduct.validate();

  const invalidProducts = [
    { ...createProductBody(), price: 10.5 },
    { ...createProductBody(), discountPrice: 2500 },
    { ...createProductBody(), stock: -1 },
  ];
  for (const invalidProduct of invalidProducts) {
    const model = new Product({
      ...invalidProduct,
      storeId: new mongoose.Types.ObjectId(),
    });
    await assert.rejects(model.validate());
  }
});

test('public product routes pass filters and only expose active products in active stores/categories', async () => {
  resetProducts();
  const listResponse = await fetch(
    `${baseUrl}/api/v1/products?category=${activeCategoryId}&store=${managerOneStoreId}&availability=in_stock&page=2&limit=5`,
  );
  const listBody = await listResponse.json();
  const activeResponse = await fetch(`${baseUrl}/api/v1/products/${ownProductId}`);
  const inactiveResponse = await fetch(`${baseUrl}/api/v1/products/${inactiveProductId}`);

  assert.equal(listResponse.status, 200);
  assert.deepEqual(listBody.data.items, []);
  assert.equal(listBody.data.page, 2);
  assert.equal(activeResponse.status, 200);
  assert.equal(inactiveResponse.status, 404);
});

test('manager product listing and updates are scoped to the authenticated assigned store', async () => {
  resetProducts();
  const managerToken = await createToken('identity-manager-one');
  const listResponse = await fetch(`${baseUrl}/api/v1/manager/products`, {
    headers: { authorization: `Bearer ${managerToken}` },
  });
  const listBody = await listResponse.json();
  assert.equal(listResponse.status, 200);
  assert.deepEqual(
    listBody.data.items.map((product: ProductDto) => product._id),
    [ownProductId, inactiveProductId],
  );

  const crossStoreUpdate = await fetch(`${baseUrl}/api/v1/manager/products/${otherProductId}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${managerToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ stock: 20 }),
  });
  assert.equal(crossStoreUpdate.status, 404);

  const ownStoreUpdate = await fetch(`${baseUrl}/api/v1/manager/products/${ownProductId}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${managerToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ stock: 20 }),
  });
  assert.equal(ownStoreUpdate.status, 200);
  assert.equal((await ownStoreUpdate.json()).data.stock, 20);
});

test('manager creation ignores no ownership fields, validates category, and uses assigned store', async () => {
  resetProducts();
  const managerToken = await createToken('identity-manager-one');
  const massAssignmentResponse = await fetch(`${baseUrl}/api/v1/manager/products`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${managerToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(createProductBody({ storeId: managerTwoStoreId })),
  });
  assert.equal(massAssignmentResponse.status, 400);

  const inactiveCategoryResponse = await fetch(`${baseUrl}/api/v1/manager/products`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${managerToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(createProductBody({ categoryId: inactiveCategoryId })),
  });
  assert.equal(inactiveCategoryResponse.status, 422);
  assert.equal((await inactiveCategoryResponse.json()).error.code, 'CATEGORY_NOT_AVAILABLE');

  const createResponse = await fetch(`${baseUrl}/api/v1/manager/products`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${managerToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(createProductBody()),
  });
  const createBody = await createResponse.json();
  assert.equal(createResponse.status, 201);
  assert.equal(createBody.data.storeId, managerOneStoreId);
  assert.equal(createBody.data.categoryId, activeCategoryId);
});

test('manager deletion safely deactivates owned products and rejects unassigned managers', async () => {
  resetProducts();
  const managerToken = await createToken('identity-manager-one');
  const deleteResponse = await fetch(`${baseUrl}/api/v1/manager/products/${ownProductId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${managerToken}` },
  });
  assert.equal(deleteResponse.status, 200);
  assert.equal((await deleteResponse.json()).data.isActive, false);
  assert.equal(products.some((product) => product._id === ownProductId), true);

  const unassignedToken = await createToken('identity-unassigned-manager');
  const unassignedResponse = await fetch(`${baseUrl}/api/v1/manager/products`, {
    headers: { authorization: `Bearer ${unassignedToken}` },
  });
  assert.equal(unassignedResponse.status, 403);
  assert.equal((await unassignedResponse.json()).error.code, 'MANAGER_STORE_NOT_ASSIGNED');
});

test('public aggregation explicitly joins only active stores and categories', () => {
  const options = {
    page: 1,
    limit: 20,
    sort: 'createdAt:desc' as const,
  };
  const listPipeline = buildPublicListPipeline(options);
  const detailPipeline = buildPublicDetailPipeline(ownProductId);
  const activeStoreLookup = listPipeline.find((stage) =>
    '$lookup' in stage && stage.$lookup.as === '_activeStore');
  const activeCategoryLookup = listPipeline.find((stage) =>
    '$lookup' in stage && stage.$lookup.as === '_activeCategory');
  const listMatch = listPipeline.find((stage) => '$match' in stage);
  const detailMatch = detailPipeline.find((stage) => '$match' in stage);

  assert.ok(listMatch && '$match' in listMatch);
  assert.ok(detailMatch && '$match' in detailMatch);
  assert.equal(listMatch.$match.isActive, true);
  assert.equal(detailMatch.$match.isActive, true);
  assert.ok(activeStoreLookup && '$lookup' in activeStoreLookup);
  assert.ok(activeCategoryLookup && '$lookup' in activeCategoryLookup);
  const storeLookupPipeline = activeStoreLookup.$lookup.pipeline;
  const categoryLookupPipeline = activeCategoryLookup.$lookup.pipeline;
  assert.ok(storeLookupPipeline);
  assert.ok(categoryLookupPipeline);
  const storeActiveMatch = storeLookupPipeline[0];
  const categoryActiveMatch = categoryLookupPipeline[0];
  assert.ok(storeActiveMatch && '$match' in storeActiveMatch);
  assert.ok(categoryActiveMatch && '$match' in categoryActiveMatch);
  assert.equal(storeActiveMatch.$match.status, 'active');
  assert.equal(categoryActiveMatch.$match.isActive, true);
});
