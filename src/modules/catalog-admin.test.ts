import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../app.js';
import { Category } from './category/category.model.js';
import type {
  CategoryDto,
  CategoryListOptions,
  CategoryRepository,
} from './category/category.controller.js';
import type {
  StoreDto,
  StoreInput,
  StoreRepository,
} from './store/store.service.js';
import { ManagerNotEligibleError } from './store/store.service.js';
import { Store, STORE_STATUSES } from './store/store.model.js';
import type { AuthenticatedUserRecord } from './user/user.types.js';

const activeManagerId = '111111111111111111111111';
const secondActiveManagerId = '444444444444444444444444';
const pendingManagerId = '222222222222222222222222';
const assignedManagerId = '333333333333333333333333';
const activeStoreId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const inactiveStoreId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const activeCategoryId = 'cccccccccccccccccccccccc';
const inactiveCategoryId = 'dddddddddddddddddddddddd';
const mutationStoreId = 'eeeeeeeeeeeeeeeeeeeeeeee';

let authServer: Server;
let apiServer: Server;
let baseUrl: string;
let authBaseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let categories: CategoryDto[];
let stores: StoreDto[];
let managers: Map<string, { status: string; storeId?: string }>;
let categoryRepository: CategoryRepository;
let storeRepository: StoreRepository;

function resetFixtures(): void {
  categories = [
    {
      _id: activeCategoryId,
      name: 'Fruit',
      slug: 'fruit',
      description: null,
      imageUrl: null,
      isActive: true,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    {
      _id: inactiveCategoryId,
      name: 'Old Produce',
      slug: 'old-produce',
      description: null,
      imageUrl: null,
      isActive: false,
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    },
  ];
  stores = [
    {
      _id: activeStoreId,
      name: 'Active Shop',
      slug: 'active-shop',
      description: null,
      address: null,
      contact: null,
      status: 'active',
      managerId: activeManagerId,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    {
      _id: inactiveStoreId,
      name: 'Inactive Shop',
      slug: 'inactive-shop',
      description: null,
      address: null,
      contact: null,
      status: 'inactive',
      managerId: assignedManagerId,
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    },
  ];
  managers = new Map([
    [activeManagerId, { status: 'active' }],
    [secondActiveManagerId, { status: 'active' }],
    [pendingManagerId, { status: 'pending' }],
    [assignedManagerId, { status: 'active', storeId: inactiveStoreId }],
  ]);
  categoryRepository = {
    async list(options: CategoryListOptions) {
      const list = options.activeOnly
        ? categories.filter((category) => category.isActive)
        : [...categories];
      return { items: list, total: list.length };
    },
    async findById(id, activeOnly) {
      const category = categories.find((item) => item._id === id);
      return category && (!activeOnly || category.isActive) ? category : null;
    },
    async create(input) {
      const category: CategoryDto = {
        _id: 'ffffffffffffffffffffffff',
        name: input.name,
        slug: input.slug,
        description: input.description ?? null,
        imageUrl: input.imageUrl ?? null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      categories.push(category);
      return category;
    },
    async update(id, input) {
      const index = categories.findIndex((item) => item._id === id);
      if (index < 0) return null;
      categories[index] = { ...categories[index], ...input, updatedAt: new Date() };
      return categories[index];
    },
    async deactivate(id) {
      const index = categories.findIndex((item) => item._id === id);
      if (index < 0) return null;
      categories[index] = {
        ...categories[index],
        isActive: false,
        updatedAt: new Date(),
      };
      return categories[index];
    },
  };
  storeRepository = {
    async list(activeOnly) {
      return activeOnly
        ? stores.filter((store) => store.status === 'active').map(({ managerId: _managerId, ...store }) => store)
        : [...stores];
    },
    async findById(id, activeOnly) {
      const store = stores.find((item) => item._id === id);
      if (!store || (activeOnly && store.status !== 'active')) return null;
      if (activeOnly) {
        const { managerId: _managerId, ...publicStore } = store;
        return publicStore;
      }
      return store;
    },
    async create(input) {
      const manager = managers.get(input.managerId);
      if (!manager || manager.status !== 'active' || manager.storeId) {
        throw new ManagerNotEligibleError();
      }
      manager.storeId = mutationStoreId;
      const store: StoreDto = {
        _id: mutationStoreId,
        name: input.name,
        slug: input.slug,
        description: input.description ?? null,
        address: input.address ?? null,
        contact: input.contact ?? null,
        status: input.status ?? 'active',
        managerId: input.managerId,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      stores.push(store);
      return store;
    },
    async update(id, input) {
      const index = stores.findIndex((item) => item._id === id);
      if (index < 0) return null;
      const store = stores[index];
      if (input.managerId && input.managerId !== store.managerId) {
        const manager = managers.get(input.managerId);
        if (!manager || manager.status !== 'active' || manager.storeId) {
          throw new ManagerNotEligibleError();
        }
        if (store.managerId) {
          const previousManager = managers.get(store.managerId);
          if (previousManager) delete previousManager.storeId;
        }
        manager.storeId = id;
      }
      stores[index] = { ...store, ...input, updatedAt: new Date() };
      return stores[index];
    },
  };
}

before(async () => {
  resetFixtures();
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'catalog-test-key';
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
      id: 'admin-user-id',
      email: 'admin@example.invalid',
      role: 'admin',
      status: 'active',
    }],
    ['identity-customer', {
      id: 'customer-user-id',
      email: 'customer@example.invalid',
      role: 'customer',
      status: 'active',
    }],
    ['identity-manager', {
      id: 'manager-user-id',
      email: 'manager@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: activeStoreId,
    }],
  ]);

  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    categoryRepository,
    storeRepository,
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Catalog test server did not bind to a TCP address.');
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

async function createToken(subject = 'identity-admin'): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'catalog-test-key' })
    .setIssuer(authBaseUrl)
    .setAudience(authBaseUrl)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(privateKey);
}

test('category and store schemas define required unique and active-list indexes', async () => {
  const categoryIndexes = Category.schema.indexes();
  const storeIndexes = Store.schema.indexes();

  assert.ok(categoryIndexes.some(([keys, options]) =>
    keys.slug === 1 && options.unique === true));
  assert.ok(categoryIndexes.some(([keys]) =>
    keys.isActive === 1 && keys.createdAt === -1));
  assert.ok(storeIndexes.some(([keys, options]) =>
    keys.slug === 1 && options.unique === true));
  assert.ok(storeIndexes.some(([keys, options]) =>
    keys.managerId === 1 && options.unique === true));
  assert.ok(storeIndexes.some(([keys]) =>
    keys.status === 1 && keys.createdAt === -1));

  const category = new Category({ name: 'Fruit', slug: 'fruit' });
  const store = new Store({
    name: 'Main Store',
    slug: 'main-store',
    managerId: new mongoose.Types.ObjectId(),
  });
  await category.validate();
  await store.validate();
  assert.equal(category.isActive, true);
  assert.equal(store.status, 'active');
  const invalidStore = new Store({
    name: 'Broken Store',
    slug: 'broken-store',
    managerId: new mongoose.Types.ObjectId(),
    status: 'unknown',
  });
  await assert.rejects(invalidStore.validate());
  assert.deepEqual(STORE_STATUSES, ['active', 'inactive']);
});

test('public category routes expose only active categories', async () => {
  resetFixtures();
  const listResponse = await fetch(`${baseUrl}/api/v1/categories`);
  const listBody = await listResponse.json();
  const activeResponse = await fetch(`${baseUrl}/api/v1/categories/${activeCategoryId}`);
  const inactiveResponse = await fetch(`${baseUrl}/api/v1/categories/${inactiveCategoryId}`);

  assert.equal(listResponse.status, 200);
  assert.deepEqual(listBody.data.items.map((category: CategoryDto) => category._id), [activeCategoryId]);
  assert.equal(activeResponse.status, 200);
  assert.equal(inactiveResponse.status, 404);
});

test('admin category routes enforce admin access, allowlisted writes, and soft deactivation', async () => {
  resetFixtures();
  const customerToken = await createToken('identity-customer');
  const forbiddenResponse = await fetch(`${baseUrl}/api/v1/admin/categories`, {
    headers: { authorization: `Bearer ${customerToken}` },
  });
  assert.equal(forbiddenResponse.status, 403);

  const adminToken = await createToken();
  const invalidCreateResponse = await fetch(`${baseUrl}/api/v1/admin/categories`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ name: 'Vegetables', slug: 'vegetables', isActive: false }),
  });
  assert.equal(invalidCreateResponse.status, 400);

  const createResponse = await fetch(`${baseUrl}/api/v1/admin/categories`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: ' Vegetables ',
      slug: 'Fresh-Vegetables',
      description: 'Produce',
      imageUrl: 'https://images.example.invalid/veg.jpg',
    }),
  });
  const createdBody = await createResponse.json();
  assert.equal(createResponse.status, 201);
  assert.equal(createdBody.data.name, 'Vegetables');
  assert.equal(createdBody.data.slug, 'fresh-vegetables');
  assert.equal(createdBody.data.isActive, true);

  const updateResponse = await fetch(`${baseUrl}/api/v1/admin/categories/${activeCategoryId}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ description: 'Updated description' }),
  });
  assert.equal(updateResponse.status, 200);

  const deactivateResponse = await fetch(
    `${baseUrl}/api/v1/admin/categories/${activeCategoryId}/deactivate`,
    { method: 'PATCH', headers: { authorization: `Bearer ${adminToken}` } },
  );
  assert.equal(deactivateResponse.status, 200);
  assert.equal((await deactivateResponse.json()).data.isActive, false);

  const hiddenResponse = await fetch(`${baseUrl}/api/v1/categories/${activeCategoryId}`);
  const adminListResponse = await fetch(`${baseUrl}/api/v1/admin/categories`, {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(hiddenResponse.status, 404);
  assert.equal((await adminListResponse.json()).data.total, 3);
});

test('public store routes expose active stores without manager assignment data', async () => {
  resetFixtures();
  const listResponse = await fetch(`${baseUrl}/api/v1/stores`);
  const listBody = await listResponse.json();
  const activeResponse = await fetch(`${baseUrl}/api/v1/stores/${activeStoreId}`);
  const inactiveResponse = await fetch(`${baseUrl}/api/v1/stores/${inactiveStoreId}`);

  assert.equal(listResponse.status, 200);
  assert.deepEqual(listBody.data.map((store: StoreDto) => store._id), [activeStoreId]);
  assert.equal('managerId' in listBody.data[0], false);
  assert.equal(activeResponse.status, 200);
  assert.equal('managerId' in (await activeResponse.json()).data, false);
  assert.equal(inactiveResponse.status, 404);
});

test('admin store routes assign only eligible managers and allow controlled reassignment', async () => {
  resetFixtures();
  const managerToken = await createToken('identity-manager');
  const forbiddenResponse = await fetch(`${baseUrl}/api/v1/admin/stores`, {
    headers: { authorization: `Bearer ${managerToken}` },
  });
  assert.equal(forbiddenResponse.status, 403);

  const adminToken = await createToken();
  const adminListResponse = await fetch(`${baseUrl}/api/v1/admin/stores`, {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminListResponse.status, 200);
  const adminStores = await adminListResponse.json();
  assert.equal(adminStores.data.length, 2);
  assert.ok(adminStores.data.some((store: StoreDto) => store.status === 'inactive'));

  for (const ineligibleManagerId of [pendingManagerId, assignedManagerId]) {
    const invalidManagerResponse = await fetch(`${baseUrl}/api/v1/admin/stores`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Ineligible Manager Store',
        slug: `ineligible-${ineligibleManagerId.slice(0, 4)}`,
        managerId: ineligibleManagerId,
      }),
    });
    assert.equal(invalidManagerResponse.status, 409);
    assert.equal((await invalidManagerResponse.json()).error.code, 'MANAGER_NOT_ELIGIBLE');
  }

  const assignedManagerResponse = await fetch(`${baseUrl}/api/v1/admin/stores`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: 'New Store',
      slug: 'new-store',
      managerId: activeManagerId,
    }),
  });
  const assignedStore = await assignedManagerResponse.json();
  assert.equal(assignedManagerResponse.status, 201);
  assert.equal(assignedStore.data.managerId, activeManagerId);
  assert.equal(managers.get(activeManagerId)?.storeId, mutationStoreId);

  const reassignResponse = await fetch(`${baseUrl}/api/v1/admin/stores/${inactiveStoreId}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      managerId: secondActiveManagerId,
      name: 'Renamed Store',
      ownerId: 'untrusted-owner',
    }),
  });
  assert.equal(reassignResponse.status, 400);

  const validReassignResponse = await fetch(`${baseUrl}/api/v1/admin/stores/${inactiveStoreId}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${adminToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      managerId: secondActiveManagerId,
      name: 'Renamed Store',
    }),
  });
  assert.equal(validReassignResponse.status, 200);
  assert.equal((await validReassignResponse.json()).data.managerId, secondActiveManagerId);
  assert.equal(managers.get(assignedManagerId)?.storeId, undefined);
  assert.equal(managers.get(secondActiveManagerId)?.storeId, inactiveStoreId);
});

