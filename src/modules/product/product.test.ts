import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type {
  ProductDto,
  PublicProductDto,
  ProductQueryOptions,
  ProductRepository,
} from './product.service.js';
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
let lastPublicQueryOptions: ProductQueryOptions | undefined;

function makeProduct(
  id: string,
  storeId: string,
  categoryId: string,
  isActive = true,
): ProductDto {
  return {
    _id: id,
    storeId,
    storeName: storeId === managerOneStoreId
      ? 'GreenBasket Market'
      : 'Neighborhood Grocer',
    categoryId,
    categoryName: categoryId === activeCategoryId
      ? 'Fresh Produce'
      : 'Inactive Category',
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
  lastPublicQueryOptions = undefined;
  products = [
    makeProduct(ownProductId, managerOneStoreId, activeCategoryId),
    makeProduct(otherProductId, managerTwoStoreId, activeCategoryId),
    makeProduct(inactiveProductId, managerOneStoreId, inactiveCategoryId, false),
  ];
  products[1].discountPrice = null;
  productRepository = {
    async listPublic(options) {
      lastPublicQueryOptions = options;
      const visible = products.filter((product) =>
        product.isActive &&
        product.categoryId === activeCategoryId &&
        (options.storeId === undefined || product.storeId === options.storeId) &&
        (options.categoryId === undefined || product.categoryId === options.categoryId) &&
        (options.q === undefined ||
          `${product.name} ${product.slug} ${product.description}`
            .toLowerCase()
            .includes(options.q.toLowerCase())) &&
        (options.minPrice === undefined ||
          (product.discountPrice ?? product.price) >= options.minPrice) &&
        (options.maxPrice === undefined ||
          (product.discountPrice ?? product.price) <= options.maxPrice) &&
        (options.availability !== 'in_stock' || product.stock > 0) &&
        (options.availability !== 'out_of_stock' || product.stock === 0) &&
        (options.hasDiscount !== true ||
          (product.discountPrice !== null && product.discountPrice !== undefined)));
      const start = (options.page - 1) * options.limit;
      return {
        items: visible.slice(start, start + options.limit).map(asPublicProduct),
        total: visible.length,
      };
    },
    async findPublicById(id) {
      const product = products.find((item) =>
        item._id === id && item.isActive && item.categoryId === activeCategoryId);
      return product ? asPublicProduct(product) : null;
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
        storeName: storeId === managerOneStoreId
          ? 'GreenBasket Market'
          : 'Neighborhood Grocer',
        categoryId: input.categoryId,
        categoryName: input.categoryId === activeCategoryId
          ? 'Fresh Produce'
          : 'Inactive Category',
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

function asPublicProduct(product: ProductDto): PublicProductDto {
  return {
    ...product,
    storeName: product.storeId === managerOneStoreId
      ? 'GreenBasket Market'
      : 'Neighborhood Grocer',
    categoryName: product.categoryId === activeCategoryId
      ? 'Fresh Produce'
      : 'Inactive Category',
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
      email: 'manager-one@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: managerOneStoreId,
    }],
    ['identity-manager-two', {
      id: 'manager-two',
      email: 'manager-two@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: managerTwoStoreId,
    }],
    ['identity-customer', {
      id: 'customer-one',
      email: 'customer-one@example.invalid',
      role: 'customer',
      status: 'active',
    }],
    ['identity-unassigned-manager', {
      id: 'unassigned-manager',
      email: 'unassigned-manager@example.invalid',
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
  assert.ok(indexes.some(([keys]) =>
    keys.isActive === 1 && keys.stock === 1));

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
  assert.deepEqual(listBody.data, []);
  assert.equal(listBody.meta.page, 2);
  assert.equal(listBody.meta.limit, 5);
  assert.equal(listBody.meta.total, 1);
  assert.equal(listBody.meta.totalPages, 1);
  assert.equal(activeResponse.status, 200);
  const activeBody = await activeResponse.json();
  assert.equal(activeBody.data.storeName, 'GreenBasket Market');
  assert.equal(activeBody.data.categoryName, 'Fresh Produce');
  assert.equal(inactiveResponse.status, 404);
});

test('public product listing combines filters using customer price and returns pagination metadata', async () => {
  resetProducts();
  const response = await fetch(
    `${baseUrl}/api/v1/products?q=Product%20cccc&category=${activeCategoryId}` +
    `&store=${managerOneStoreId}&minPrice=2000&maxPrice=2000` +
    '&availability=in_stock&hasDiscount=true&page=1&limit=5&sort=price%3Aasc',
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0]._id, ownProductId);
  assert.equal(body.data[0].storeName, 'GreenBasket Market');
  assert.equal(body.data[0].categoryName, 'Fresh Produce');
  assert.deepEqual(lastPublicQueryOptions, {
    page: 1,
    limit: 5,
    q: 'Product cccc',
    categoryId: activeCategoryId,
    storeId: managerOneStoreId,
    minPrice: 2000,
    maxPrice: 2000,
    availability: 'in_stock',
    hasDiscount: true,
    sort: 'price:asc',
  });
  assert.deepEqual(body.meta, {
    page: 1,
    limit: 5,
    total: 1,
    totalPages: 1,
  });
});

test('public product listing validates query bounds and returns empty pagination results', async () => {
  resetProducts();
  const invalidQueries = [
    'page=0',
    'limit=101',
    'page=9007199254740991&limit=100',
    'sort=price%3Aup',
    'minPrice=2001&maxPrice=2000',
    'category=not-an-object-id',
    'availability=available',
    'hasDiscount=false',
    `q=${'x'.repeat(101)}`,
    'unknown=value',
  ];
  for (const query of invalidQueries) {
    const response = await fetch(`${baseUrl}/api/v1/products?${query}`);
    const body = await response.json();
    assert.equal(response.status, 400, query);
    assert.equal(body.error.code, 'VALIDATION_ERROR', query);
  }

  const emptyResponse = await fetch(
    `${baseUrl}/api/v1/products?minPrice=3001&maxPrice=4000`,
  );
  const emptyBody = await emptyResponse.json();
  assert.equal(emptyResponse.status, 200);
  assert.deepEqual(emptyBody.data, []);
  assert.deepEqual(emptyBody.meta, {
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 0,
  });

  const discountedResponse = await fetch(`${baseUrl}/api/v1/products?hasDiscount=true`);
  const discountedBody = await discountedResponse.json();
  assert.equal(discountedResponse.status, 200);
  assert.deepEqual(
    discountedBody.data.map((product: PublicProductDto) => product._id),
    [ownProductId],
  );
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
    listBody.data.map((product: ProductDto) => product._id),
    [ownProductId, inactiveProductId],
  );
  assert.equal(listBody.data[0].storeName, 'GreenBasket Market');
  assert.equal(listBody.data[0].categoryName, 'Fresh Produce');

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
  const ownStoreUpdateBody = await ownStoreUpdate.json();
  assert.equal(ownStoreUpdate.status, 200);
  assert.equal(ownStoreUpdateBody.data.stock, 20);
  assert.equal(ownStoreUpdateBody.data.storeName, 'GreenBasket Market');
  assert.equal(ownStoreUpdateBody.data.categoryName, 'Fresh Produce');
});

test('manager product update accepts discountPrice null to remove a discount', async () => {
  resetProducts();
  const managerToken = await createToken('identity-manager-one');
  assert.equal(products[0].discountPrice, 2000);

  const clearDiscount = await fetch(
    `${baseUrl}/api/v1/manager/products/${ownProductId}`,
    {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${managerToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ discountPrice: null }),
    },
  );
  assert.equal(clearDiscount.status, 200);
  assert.equal((await clearDiscount.json()).data.discountPrice, null);
  assert.equal(
    products.find((product) => product._id === ownProductId)?.discountPrice,
    null,
  );

  const publicResponse = await fetch(`${baseUrl}/api/v1/products/${ownProductId}`);
  assert.equal(publicResponse.status, 200);
  assert.equal((await publicResponse.json()).data.discountPrice, null);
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
  assert.equal(createBody.data.storeName, 'GreenBasket Market');
  assert.equal(createBody.data.categoryName, 'Fresh Produce');
});

test('manager deletion safely deactivates owned products and rejects unassigned managers', async () => {
  resetProducts();
  const managerToken = await createToken('identity-manager-one');
  const crossStoreDelete = await fetch(`${baseUrl}/api/v1/manager/products/${otherProductId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${managerToken}` },
  });
  assert.equal(crossStoreDelete.status, 404);
  assert.equal(
    products.find((product) => product._id === otherProductId)?.isActive,
    true,
  );

  const deleteResponse = await fetch(`${baseUrl}/api/v1/manager/products/${ownProductId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${managerToken}` },
  });
  const deleteBody = await deleteResponse.json();
  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteBody.data.isActive, false);
  assert.equal(deleteBody.data.storeName, 'GreenBasket Market');
  assert.equal(deleteBody.data.categoryName, 'Fresh Produce');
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
  assert.equal(storeLookupPipeline[1] && '$project' in storeLookupPipeline[1]
    ? storeLookupPipeline[1].$project.name
    : undefined, 1);
  assert.equal(categoryLookupPipeline[1] && '$project' in categoryLookupPipeline[1]
    ? categoryLookupPipeline[1].$project.name
    : undefined, 1);
  const detailProjection = detailPipeline.find((stage) => '$project' in stage);
  assert.ok(detailProjection && '$project' in detailProjection);
  assert.deepEqual(detailProjection.$project.storeName, {
    $arrayElemAt: ['$_activeStore.name', 0],
  });
  assert.deepEqual(detailProjection.$project.categoryName, {
    $arrayElemAt: ['$_activeCategory.name', 0],
  });
  const facetStage = listPipeline.find((stage) => '$facet' in stage);
  assert.ok(facetStage && '$facet' in facetStage);
  const defaultSort = facetStage.$facet.items.find((stage) => '$sort' in stage);
  assert.ok(defaultSort && '$sort' in defaultSort);
  assert.deepEqual(defaultSort.$sort, { createdAt: -1, _id: -1 });
});

test('public product pipeline applies combined filters and sorts by effective customer price', () => {
  const options: ProductQueryOptions = {
    page: 2,
    limit: 10,
    q: 'apples',
    categoryId: activeCategoryId,
    storeId: managerOneStoreId,
    minPrice: 1900,
    maxPrice: 2100,
    availability: 'in_stock',
    hasDiscount: true,
    sort: 'price:asc',
  };
  const pipeline = buildPublicListPipeline(options);
  const initialMatch = pipeline[0];
  assert.ok(initialMatch && '$match' in initialMatch);
  assert.equal(initialMatch.$match.isActive, true);
  assert.equal(initialMatch.$match.categoryId?.toString(), activeCategoryId);
  assert.equal(initialMatch.$match.storeId?.toString(), managerOneStoreId);
  assert.deepEqual(initialMatch.$match.stock, { $gt: 0 });
  assert.deepEqual(initialMatch.$match.discountPrice, { $exists: true, $ne: null });
  assert.ok(initialMatch.$match.$or);
  assert.equal('price' in initialMatch.$match, false);

  const effectivePriceSet = pipeline.find((stage) =>
    '$set' in stage && '_effectivePrice' in stage.$set);
  assert.ok(effectivePriceSet && '$set' in effectivePriceSet);
  assert.deepEqual(effectivePriceSet.$set._effectivePrice, {
    $ifNull: ['$discountPrice', '$price'],
  });
  const effectivePriceMatch = pipeline.find((stage) =>
    '$match' in stage && '_effectivePrice' in stage.$match);
  assert.ok(effectivePriceMatch && '$match' in effectivePriceMatch);
  assert.deepEqual(effectivePriceMatch.$match._effectivePrice, {
    $gte: 1900,
    $lte: 2100,
  });

  const facetStage = pipeline.find((stage) => '$facet' in stage);
  assert.ok(facetStage && '$facet' in facetStage);
  const itemStages = facetStage.$facet.items;
  const sortStage = itemStages.find((stage) => '$sort' in stage);
  const skipStage = itemStages.find((stage) => '$skip' in stage);
  const limitStage = itemStages.find((stage) => '$limit' in stage);
  assert.ok(sortStage && '$sort' in sortStage);
  assert.deepEqual(sortStage.$sort, { _effectivePrice: 1, _id: 1 });
  assert.ok(skipStage && '$skip' in skipStage);
  assert.equal(skipStage.$skip, 10);
  assert.ok(limitStage && '$limit' in limitStage);
  assert.equal(limitStage.$limit, 10);

  const expectedSorts = [
    ['createdAt:desc', { createdAt: -1, _id: -1 }],
    ['price:asc', { _effectivePrice: 1, _id: 1 }],
    ['price:desc', { _effectivePrice: -1, _id: 1 }],
    ['name:asc', { name: 1, _id: 1 }],
  ] as const;
  for (const [sort, expected] of expectedSorts) {
    const sortedPipeline = buildPublicListPipeline({
      page: 1,
      limit: 10,
      sort,
    });
    const sortedFacet = sortedPipeline.find((stage) => '$facet' in stage);
    assert.ok(sortedFacet && '$facet' in sortedFacet);
    const sortedItemStage = sortedFacet.$facet.items.find((stage) => '$sort' in stage);
    assert.ok(sortedItemStage && '$sort' in sortedItemStage);
    assert.deepEqual(sortedItemStage.$sort, expected);
  }
});
