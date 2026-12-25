import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import { Order } from '../order/order.model.js';
import { Store } from '../store/store.model.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';
import type {
  AdminManagerDto,
  AdminRepository,
  AdminTransactionDto,
  AdminTransactionPage,
  AdminTransactionQuery,
} from './admin.service.js';
import {
  AdminManagerNotFoundError,
  AdminManagerStateError,
  buildAdminManagersPipeline,
  buildAdminTransactionsPipeline,
} from './admin.service.js';

const adminId = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const managerOneId = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const managerTwoId = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const managerThreeId = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const unknownManagerId = 'aaaaaaaaaaaaaaaaaaaaaaa9';
const customerOneId = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const storeOneId = '111111111111111111111111';
const transactionOneId = '555555555555555551';
const transactionTwoId = '555555555555555552';
const orderOneId = '444444444444444444444441';
const orderTwoId = '444444444444444444444442';
const codOrderOneId = '444444444444444444444443';
const codOrderTwoId = '444444444444444444444444';

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let repository: FakeAdminRepository;

function cloneManager(manager: AdminManagerDto): AdminManagerDto {
  return { ...manager, createdAt: new Date(manager.createdAt) };
}

function cloneTransaction(transaction: AdminTransactionDto): AdminTransactionDto {
  return {
    ...transaction,
    createdAt: new Date(transaction.createdAt),
    paidAt: transaction.paidAt ? new Date(transaction.paidAt) : null,
  };
}

class FakeAdminRepository implements AdminRepository {
  managers = new Map<string, AdminManagerDto>();
  transactions: AdminTransactionDto[] = [];
  lastTransactionQuery: AdminTransactionQuery | null = null;

  reset(): void {
    this.managers = new Map();
    this.transactions = [];
    this.lastTransactionQuery = null;
  }

  seedManagers(): void {
    this.managers = new Map([
      [managerOneId, {
        id: managerOneId,
        name: 'Pending Manager',
        email: 'pending@example.invalid',
        photoUrl: null,
        role: 'manager',
        status: 'pending',
        storeId: null,
        storeName: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      }],
      [managerTwoId, {
        id: managerTwoId,
        name: 'Active Manager',
        email: 'active@example.invalid',
        photoUrl: 'https://images.example.invalid/manager.jpg',
        role: 'manager',
        status: 'active',
        storeId: storeOneId,
        storeName: 'GreenBasket Market',
        createdAt: new Date('2026-12-02T00:00:00.000Z'),
      }],
      [managerThreeId, {
        id: managerThreeId,
        name: 'Disabled Manager',
        email: 'disabled@example.invalid',
        photoUrl: null,
        role: 'manager',
        status: 'disabled',
        storeId: null,
        storeName: null,
        createdAt: new Date('2026-12-03T00:00:00.000Z'),
      }],
    ]);
  }

  seedTransactions(): void {
    this.transactions = [
      {
        id: transactionOneId,
        orderId: orderOneId,
        orderNumber: 'GB-2026-0001',
        customerId: customerOneId,
        storeId: storeOneId,
        paymentMethod: 'stripe',
        amount: 24000,
        currency: 'BDT',
        paymentStatus: 'unpaid',
        providerReference: 'cs_test_unpaid',
        createdAt: new Date('2026-12-22T04:00:00.000Z'),
        paidAt: null,
      },
      {
        id: transactionTwoId,
        orderId: orderTwoId,
        orderNumber: 'GB-2026-0002',
        customerId: customerOneId,
        storeId: storeOneId,
        paymentMethod: 'stripe',
        amount: 30000,
        currency: 'BDT',
        paymentStatus: 'paid',
        providerReference: 'cs_test_paid',
        createdAt: new Date('2026-12-22T03:00:00.000Z'),
        paidAt: new Date('2026-12-22T03:05:00.000Z'),
      },
      {
        id: codOrderOneId,
        orderId: codOrderOneId,
        orderNumber: 'GB-2026-0003',
        customerId: customerOneId,
        storeId: storeOneId,
        paymentMethod: 'cash_on_delivery',
        amount: 18000,
        currency: 'BDT',
        paymentStatus: 'unpaid',
        providerReference: null,
        createdAt: new Date('2026-12-22T02:00:00.000Z'),
        paidAt: null,
      },
      {
        id: codOrderTwoId,
        orderId: codOrderTwoId,
        orderNumber: 'GB-2026-0004',
        customerId: customerOneId,
        storeId: storeOneId,
        paymentMethod: 'cash_on_delivery',
        amount: 21000,
        currency: 'BDT',
        paymentStatus: 'paid',
        providerReference: null,
        createdAt: new Date('2026-12-22T01:00:00.000Z'),
        paidAt: new Date('2026-12-22T02:00:00.000Z'),
      },
    ];
  }

  async listManagers(): Promise<AdminManagerDto[]> {
    return [...this.managers.values()]
      .sort((left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.localeCompare(left.id))
      .map(cloneManager);
  }

  async activateManager(id: string): Promise<AdminManagerDto> {
    const manager = this.managers.get(id);
    if (!manager) throw new AdminManagerNotFoundError();
    if (manager.status !== 'pending') {
      throw new AdminManagerStateError('Only pending managers can be activated.');
    }
    manager.status = 'active';
    return cloneManager(manager);
  }

  async disableManager(id: string): Promise<AdminManagerDto> {
    const manager = this.managers.get(id);
    if (!manager) throw new AdminManagerNotFoundError();
    if (manager.status === 'disabled') {
      throw new AdminManagerStateError('The manager is already disabled.');
    }
    manager.status = 'disabled';
    return cloneManager(manager);
  }

  async listTransactions(query: AdminTransactionQuery): Promise<AdminTransactionPage> {
    this.lastTransactionQuery = { ...query };
    const filtered = this.transactions
      .filter((transaction) =>
        query.paymentStatus === undefined ||
        transaction.paymentStatus === query.paymentStatus)
      .sort((left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.localeCompare(left.id));
    const start = (query.page - 1) * query.limit;
    return {
      items: filtered.slice(start, start + query.limit).map(cloneTransaction),
      total: filtered.length,
    };
  }
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'admin-test-key' })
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
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  return fetch(`${baseUrl}${path}`, { ...options, headers });
}

before(async () => {
  repository = new FakeAdminRepository();
  repository.reset();
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'admin-test-key';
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
    ['identity-manager', {
      id: managerTwoId,
      email: 'manager@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: storeOneId,
    }],
    ['identity-customer', {
      id: customerOneId,
      email: 'customer@example.invalid',
      role: 'customer',
      status: 'active',
    }],
  ]);

  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    adminRepository: repository,
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Admin test server did not bind to a TCP address.');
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

test('admin manager list exposes registrations to admins only', async () => {
  repository.reset();
  repository.seedManagers();

  assert.equal((await request('/api/v1/admin/managers')).status, 401);
  assert.equal(
    (await request('/api/v1/admin/managers', 'identity-manager')).status,
    403,
  );

  const response = await request('/api/v1/admin/managers', 'identity-admin');
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.data.map((manager: AdminManagerDto) => manager.id), [
    managerThreeId,
    managerTwoId,
    managerOneId,
  ]);
  const activeManager = body.data.find(
    (manager: AdminManagerDto) => manager.id === managerTwoId,
  );
  assert.deepEqual(activeManager, {
    id: managerTwoId,
    name: 'Active Manager',
    email: 'active@example.invalid',
    photoUrl: 'https://images.example.invalid/manager.jpg',
    role: 'manager',
    status: 'active',
    storeId: storeOneId,
    storeName: 'GreenBasket Market',
    createdAt: '2026-12-02T00:00:00.000Z',
  });
  assert.equal('authSubject' in activeManager, false);
});

test('admin manager activation and disable endpoints enforce state transitions', async () => {
  repository.reset();
  repository.seedManagers();

  const invalidId = await request(
    '/api/v1/admin/managers/not-an-id/activate',
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(invalidId.status, 400);
  assert.equal((await invalidId.json()).error.code, 'VALIDATION_ERROR');

  const extraBody = await request(
    `/api/v1/admin/managers/${managerOneId}/activate`,
    'identity-admin',
    { method: 'PATCH', body: JSON.stringify({ status: 'active' }) },
  );
  assert.equal(extraBody.status, 400);

  const unknown = await request(
    `/api/v1/admin/managers/${unknownManagerId}/activate`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, 'NOT_FOUND');

  const managerForbidden = await request(
    `/api/v1/admin/managers/${managerOneId}/activate`,
    'identity-manager',
    { method: 'PATCH' },
  );
  assert.equal(managerForbidden.status, 403);

  const activated = await request(
    `/api/v1/admin/managers/${managerOneId}/activate`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(activated.status, 200);
  assert.equal((await activated.json()).data.status, 'active');
  assert.equal(repository.managers.get(managerOneId)?.status, 'active');

  const reactivated = await request(
    `/api/v1/admin/managers/${managerOneId}/activate`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(reactivated.status, 409);
  assert.equal((await reactivated.json()).error.code, 'RESOURCE_CONFLICT');

  const activateDisabled = await request(
    `/api/v1/admin/managers/${managerThreeId}/activate`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(activateDisabled.status, 409);

  const disabled = await request(
    `/api/v1/admin/managers/${managerOneId}/disable`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(disabled.status, 200);
  assert.equal((await disabled.json()).data.status, 'disabled');
  assert.equal(repository.managers.get(managerOneId)?.status, 'disabled');

  const disableAgain = await request(
    `/api/v1/admin/managers/${managerOneId}/disable`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(disableAgain.status, 409);
  assert.equal((await disableAgain.json()).error.code, 'RESOURCE_CONFLICT');

  const disableMissing = await request(
    `/api/v1/admin/managers/${unknownManagerId}/disable`,
    'identity-admin',
    { method: 'PATCH' },
  );
  assert.equal(disableMissing.status, 404);
});

test('admin transaction list includes Stripe and cash-on-delivery rows with filtering and pagination', async () => {
  repository.reset();
  repository.seedTransactions();

  assert.equal(
    (await request('/api/v1/admin/transactions', 'identity-manager')).status,
    403,
  );
  assert.equal(
    (await request('/api/v1/admin/transactions', 'identity-customer')).status,
    403,
  );

  const allResponse = await request('/api/v1/admin/transactions', 'identity-admin');
  const allBody = await allResponse.json();
  assert.equal(allResponse.status, 200);
  assert.deepEqual(allBody.meta, {
    page: 1,
    limit: 20,
    total: 4,
    totalPages: 1,
  });
  assert.deepEqual(allBody.data.map((transaction: AdminTransactionDto) => transaction.id), [
    transactionOneId,
    transactionTwoId,
    codOrderOneId,
    codOrderTwoId,
  ]);
  const codPaid = allBody.data.find(
    (transaction: AdminTransactionDto) => transaction.id === codOrderTwoId,
  );
  assert.equal(codPaid.paymentMethod, 'cash_on_delivery');
  assert.equal(codPaid.providerReference, null);
  assert.equal(codPaid.paidAt, '2026-12-22T02:00:00.000Z');
  const codUnpaid = allBody.data.find(
    (transaction: AdminTransactionDto) => transaction.id === codOrderOneId,
  );
  assert.equal(codUnpaid.providerReference, null);
  assert.equal(codUnpaid.paidAt, null);

  const paidResponse = await request(
    '/api/v1/admin/transactions?paymentStatus=paid',
    'identity-admin',
  );
  const paidBody = await paidResponse.json();
  assert.equal(paidResponse.status, 200);
  assert.equal(paidBody.meta.total, 2);
  assert.ok(paidBody.data.every(
    (transaction: AdminTransactionDto) => transaction.paymentStatus === 'paid',
  ));
  assert.ok(paidBody.data.some(
    (transaction: AdminTransactionDto) => transaction.paymentMethod === 'cash_on_delivery',
  ));
  assert.deepEqual(repository.lastTransactionQuery, {
    paymentStatus: 'paid',
    page: 1,
    limit: 20,
  });

  const pagedResponse = await request(
    '/api/v1/admin/transactions?paymentStatus=unpaid&page=2&limit=1',
    'identity-admin',
  );
  const pagedBody = await pagedResponse.json();
  assert.equal(pagedResponse.status, 200);
  assert.deepEqual(pagedBody.meta, {
    page: 2,
    limit: 1,
    total: 2,
    totalPages: 2,
  });
  assert.equal(pagedBody.data.length, 1);
  assert.equal(pagedBody.data[0].id, codOrderOneId);

  for (const invalidQuery of [
    'paymentStatus=pending',
    'paymentStatus=paid&status=paid',
    'page=0',
    'limit=101',
  ]) {
    const invalidResponse = await request(
      `/api/v1/admin/transactions?${invalidQuery}`,
      'identity-admin',
    );
    assert.equal(invalidResponse.status, 400, invalidQuery);
    assert.equal((await invalidResponse.json()).error.code, 'VALIDATION_ERROR');
  }
});

test('admin pipelines scope registrations and union cash-on-delivery transactions', () => {
  const managerPipeline = buildAdminManagersPipeline();
  const managerMatch = managerPipeline[0] as { $match: Record<string, unknown> };
  assert.deepEqual(managerMatch.$match, { role: 'manager' });
  const lookup = managerPipeline.find((stage) => '$lookup' in stage) as {
    $lookup: { from: string };
  };
  assert.equal(lookup.$lookup.from, Store.collection.name);
  const managerProjection = managerPipeline.find((stage) => '$project' in stage) as {
    $project: Record<string, unknown>;
  };
  assert.equal('authSubject' in managerProjection.$project, false);
  assert.equal('storeName' in managerProjection.$project, true);

  const filteredPipeline = buildAdminTransactionsPipeline({
    paymentStatus: 'paid',
    page: 2,
    limit: 5,
  });
  const paymentMatch = filteredPipeline[0] as { $match: Record<string, unknown> };
  assert.deepEqual(paymentMatch.$match, { paymentStatus: 'paid' });

  const union = filteredPipeline.find((stage) => '$unionWith' in stage) as unknown as {
    $unionWith: { coll: string; pipeline: Array<Record<string, unknown>> };
  };
  assert.equal(union.$unionWith.coll, Order.collection.name);
  const codMatch = union.$unionWith.pipeline[0] as { $match: Record<string, unknown> };
  assert.deepEqual(codMatch.$match, {
    paymentMethod: 'cash_on_delivery',
    paymentStatus: 'paid',
  });
  const codProjection = union.$unionWith.pipeline[1] as {
    $project: Record<string, unknown>;
  };
  assert.deepEqual(codProjection.$project.providerReference, { $literal: null });
  assert.deepEqual(codProjection.$project.paidAt, {
    $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$updatedAt', null],
  });

  const facet = filteredPipeline.find((stage) => '$facet' in stage) as unknown as {
    $facet: { items: Array<Record<string, unknown>>; total: Array<Record<string, unknown>> };
  };
  const skipStage = facet.$facet.items.find((stage) => '$skip' in stage);
  const limitStage = facet.$facet.items.find((stage) => '$limit' in stage);
  assert.deepEqual(skipStage, { $skip: 5 });
  assert.deepEqual(limitStage, { $limit: 5 });
  assert.deepEqual(facet.$facet.total, [{ $count: 'count' }]);

  const unfilteredPipeline = buildAdminTransactionsPipeline({ page: 1, limit: 20 });
  assert.deepEqual(
    (unfilteredPipeline[0] as { $match: Record<string, unknown> }).$match,
    {},
  );
  const unfilteredUnion = unfilteredPipeline.find((stage) => '$unionWith' in stage) as unknown as {
    $unionWith: { pipeline: Array<Record<string, unknown>> };
  };
  assert.deepEqual(
    (unfilteredUnion.$unionWith.pipeline[0] as { $match: Record<string, unknown> }).$match,
    { paymentMethod: 'cash_on_delivery' },
  );
});
