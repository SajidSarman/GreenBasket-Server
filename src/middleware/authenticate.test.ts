/// <reference path="../types/express.d.ts" />
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createAuthenticate } from './authenticate.js';
import { createUserRouter } from '../modules/user/user.route.js';
import type {
  UserOnboardingRepository,
  UserProfile,
  UserProfileRepository,
} from '../modules/user/user.controller.js';
import {
  managerOwnsStore,
  requireAdmin,
  requireCustomer,
  requireManager,
} from './authorize.js';
import type { AuthenticatedUserRecord } from '../modules/user/user.types.js';
import { sendError, sendSuccess } from '../utils/apiResponse.js';

let server: Server;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let profiles: Map<string, UserProfile>;

before(async () => {
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'test-key';
  publicJwk.alg = 'EdDSA';
  publicJwk.use = 'sig';

  users = new Map([
    ['identity-user-1', {
      id: 'backend-user-1',
      email: 'customer@example.invalid',
      role: 'customer',
      status: 'active',
    }],
    ['pending-manager', {
      id: 'backend-pending-manager',
      email: 'pending@example.invalid',
      role: 'manager',
      status: 'pending',
    }],
    ['disabled-customer', {
      id: 'backend-disabled',
      email: 'disabled@example.invalid',
      role: 'customer',
      status: 'disabled',
    }],
    ['identity-manager', {
      id: 'backend-manager',
      email: 'manager@example.invalid',
      role: 'manager',
      status: 'active',
      storeId: 'assigned-store',
    }],
    ['identity-admin', {
      id: 'backend-admin',
      email: 'admin@example.invalid',
      role: 'admin',
      status: 'active',
    }],
  ]);
  profiles = new Map([
    ['backend-user-1', {
      name: 'Customer Name',
      email: 'customer@example.invalid',
      photoUrl: null,
      deliveryAddress: null,
      role: 'customer',
      status: 'active',
    }],
    ['backend-pending-manager', {
      name: 'Pending Manager',
      email: 'pending@example.invalid',
      photoUrl: null,
      deliveryAddress: null,
      role: 'manager',
      status: 'pending',
    }],
    ['backend-disabled', {
      name: 'Disabled Customer',
      email: 'disabled@example.invalid',
      photoUrl: null,
      deliveryAddress: null,
      role: 'customer',
      status: 'disabled',
    }],
  ]);

  const testApp = express();
  testApp.use(express.json());
  testApp.get('/api/auth/jwks', (_req, res) => res.json({ keys: [publicJwk] }));
  server = await new Promise<Server>((resolve) => {
    const listeningServer = testApp.listen(0, () => resolve(listeningServer));
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Authentication test server did not bind to a TCP address.');
  }

  baseUrl = `http://127.0.0.1:${address.port}`;

  const profileRepository: UserProfileRepository = {
    async findProfileById(id) {
      return profiles.get(id) ?? null;
    },
    async updateActiveProfileById(id, updates) {
      const profile = profiles.get(id);
      if (!profile || profile.status !== 'active') {
        return null;
      }

      const updatedProfile = { ...profile, ...updates };
      profiles.set(id, updatedProfile);
      return updatedProfile;
    },
  };
  const profilesBySubject = new Map<string, UserProfile>([
    [
      'identity-user-1',
      {
        name: 'Customer Name',
        email: 'customer@example.invalid',
        photoUrl: null,
        deliveryAddress: null,
        role: 'customer',
        status: 'active',
      },
    ],
    [
      'pending-manager',
      {
        name: 'Pending Manager',
        email: 'pending@example.invalid',
        photoUrl: null,
        deliveryAddress: null,
        role: 'manager',
        status: 'pending',
      },
    ],
  ]);
  const onboardingRepository: UserOnboardingRepository = {
    async findProfileBySubject(subject) {
      return profilesBySubject.get(subject) ?? null;
    },
    async createProfile(input) {
      const profile: UserProfile = {
        name: input.name,
        email: input.email,
        photoUrl: input.photoUrl,
        deliveryAddress: null,
        role: input.role,
        status: input.status,
      };
      const id = `backend-${input.authSubject}`;

      profilesBySubject.set(input.authSubject, profile);
      profiles.set(id, profile);
      users.set(input.authSubject, {
        id,
        email: input.email,
        role: input.role,
        status: input.status,
      });

      return { profile, created: true };
    },
  };
  testApp.use(
    '/api/v1/users',
    createUserRouter({
      authBaseUrl: baseUrl,
      findUserBySubject: async (subject) => users.get(subject) ?? null,
      profileRepository,
      onboardingRepository,
    }),
  );

  testApp.get(
    '/protected',
    createAuthenticate({
      authBaseUrl: baseUrl,
      findUserBySubject: async (subject) => users.get(subject) ?? null,
    }),
    (req, res) => sendSuccess(res, req.authUser),
  );
  const authenticate = createAuthenticate({
    authBaseUrl: baseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
  });
  testApp.get('/customer-only', authenticate, requireCustomer, (_req, res) => sendSuccess(res, { access: 'customer' }));
  testApp.get('/admin-only', authenticate, requireAdmin, (_req, res) => sendSuccess(res, { access: 'admin' }));
  testApp.get('/manager/stores/:storeId', authenticate, requireManager, (req, res) => {
    const storeId = req.params.storeId;
    if (typeof storeId !== 'string' || !managerOwnsStore(req, storeId)) {
      sendError(res, 403, 'FORBIDDEN', 'You are not allowed to access this store.');
      return;
    }

    sendSuccess(res, { storeId: req.authUser?.storeId });
  });
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
});

async function createToken(options: {
  subject?: string;
  issuer?: string;
  audience?: string;
  expiresAt?: number;
  identityClaims?: {
    name?: string;
    email?: string;
    image?: string | null;
  };
} = {}): Promise<string> {
  const identityClaims = options.identityClaims ?? {
    name: 'Signed In User',
    email: 'signed-in@example.invalid',
    image: null,
  };

  return new SignJWT({
    role: 'admin',
    userId: 'untrusted-user-id',
    ...identityClaims,
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'test-key' })
    .setIssuer(options.issuer ?? baseUrl)
    .setAudience(options.audience ?? baseUrl)
    .setSubject(options.subject ?? 'identity-user-1')
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? Math.floor(Date.now() / 1000) + 60)
    .sign(privateKey);
}

test('verified subject maps to backend user and ignores token role/userId claims', async () => {
  const token = await createToken();
  const response = await fetch(`${baseUrl}/protected`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body.data, {
    id: 'backend-user-1',
    email: 'customer@example.invalid',
    role: 'customer',
    status: 'active',
  });
});

test('rejects requests without a bearer token', async () => {
  const response = await fetch(`${baseUrl}/protected`);

  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, 'UNAUTHENTICATED');
});

test('rejects invalid issuer, audience, and expired tokens', async () => {
  const invalidTokens = [
    await createToken({ issuer: 'https://untrusted.example' }),
    await createToken({ audience: 'another-service' }),
    await createToken({ expiresAt: Math.floor(Date.now() / 1000) - 1 }),
    await createToken({ expiresAt: Math.floor(Date.now() / 1000) + 16 * 60 }),
  ];

  for (const token of invalidTokens) {
    const response = await fetch(`${baseUrl}/protected`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 401);
  }
});

test('rejects tokens signed with an unexpected algorithm', async () => {
  const token = await new SignJWT({ sub: 'identity-user-1', iss: baseUrl, aud: baseUrl })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(new TextEncoder().encode('test-only-signing-key'));
  const response = await fetch(`${baseUrl}/protected`, {
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.status, 401);
});

test('rejects a token with an invalid signature', async () => {
  const token = await createToken();
  const [header, payload, signature] = token.split('.');
  const alteredSignature = `${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`;
  const response = await fetch(`${baseUrl}/protected`, {
    headers: { authorization: `Bearer ${header}.${payload}.${alteredSignature}` },
  });

  assert.equal(response.status, 401);
});

test('rejects identities without an active backend user record', async () => {
  const token = await createToken({ subject: 'unknown-identity' });
  const response = await fetch(`${baseUrl}/protected`, {
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    success: false,
    error: {
      code: 'USER_NOT_REGISTERED',
      message: 'No active GreenBasket account is linked to this identity.',
    },
  });
});

test('rejects pending and disabled backend users', async () => {
  for (const [subject, expectedCode] of [
    ['pending-manager', 'MANAGER_PENDING'],
    ['disabled-customer', 'USER_DISABLED'],
  ]) {
    const token = await createToken({ subject });
    const response = await fetch(`${baseUrl}/protected`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await response.json();

    assert.equal(response.status, 403);
    assert.equal(body.error.code, expectedCode);
  }
});

test('GET /api/v1/users/me returns profiles for active, pending, and disabled users', async () => {
  const expectedProfiles = [
    ['identity-user-1', profiles.get('backend-user-1')],
    ['pending-manager', profiles.get('backend-pending-manager')],
    ['disabled-customer', profiles.get('backend-disabled')],
  ] as const;

  for (const [subject, expectedProfile] of expectedProfiles) {
    const token = await createToken({ subject });
    const response = await fetch(`${baseUrl}/api/v1/users/me`, {
      headers: { authorization: `Bearer ${token}` },
    });

    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, expectedProfile);
  }
});

test('POST /api/v1/users/me creates active customers and pending managers from verified claims', async () => {
  const registrations = [
    {
      subject: 'new-customer',
      role: 'customer',
      identityClaims: {
        name: 'New Customer',
        email: 'new-customer@example.invalid',
        image: null,
      },
      expectedStatus: 'active',
    },
    {
      subject: 'new-manager',
      role: 'manager',
      identityClaims: {
        name: 'New Manager',
        email: 'new-manager@example.invalid',
        image: 'https://images.example.invalid/new-manager.jpg',
      },
      expectedStatus: 'pending',
    },
  ] as const;

  for (const registration of registrations) {
    const token = await createToken({
      subject: registration.subject,
      identityClaims: registration.identityClaims,
    });
    const response = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ requestedRole: registration.role }),
    });

    assert.equal(response.status, 201);
    assert.deepEqual((await response.json()).data, {
      name: registration.identityClaims.name,
      email: registration.identityClaims.email,
      photoUrl: registration.identityClaims.image,
      deliveryAddress: null,
      role: registration.role,
      status: registration.expectedStatus,
    });
  }
});

test('POST /api/v1/users/me does not change an existing user role or status', async () => {
  const existingUsers = [
    {
      subject: 'identity-user-1',
      requestedRole: 'manager',
      expectedProfile: {
        name: 'Customer Name',
        email: 'customer@example.invalid',
        photoUrl: null,
        deliveryAddress: null,
        role: 'customer',
        status: 'active',
      },
    },
    {
      subject: 'pending-manager',
      requestedRole: 'customer',
      expectedProfile: {
        name: 'Pending Manager',
        email: 'pending@example.invalid',
        photoUrl: null,
        deliveryAddress: null,
        role: 'manager',
        status: 'pending',
      },
    },
  ] as const;

  for (const existingUser of existingUsers) {
    const token = await createToken({ subject: existingUser.subject });
    const response = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ requestedRole: existingUser.requestedRole }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, existingUser.expectedProfile);
  }
});

test('POST /api/v1/users/me rejects admin signup and incomplete verified claims', async () => {
  const token = await createToken({ subject: 'invalid-registration' });
  const invalidRoleResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ requestedRole: 'admin' }),
  });
  assert.equal(invalidRoleResponse.status, 400);
  assert.equal((await invalidRoleResponse.json()).error.code, 'VALIDATION_ERROR');

  const incompleteToken = await createToken({
    subject: 'incomplete-registration',
    identityClaims: { name: 'Missing Email' },
  });
  const incompleteResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${incompleteToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ requestedRole: 'customer' }),
  });
  assert.equal(incompleteResponse.status, 422);
  assert.equal(
    (await incompleteResponse.json()).error.code,
    'IDENTITY_PROFILE_INCOMPLETE',
  );
});

test('POST /api/v1/users/me rejects identity fields from the request and uses verified JWT identity', async () => {
  const subject = 'token-identity-only';
  const token = await createToken({
    subject,
    identityClaims: {
      name: 'Verified Token Name',
      email: 'verified-token@example.invalid',
      image: 'https://images.example.invalid/verified-token.jpg',
    },
  });
  const forgedRequest = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      requestedRole: 'customer',
      authSubject: 'forged-subject',
      userId: 'forged-user-id',
      name: 'Forged Name',
      email: 'forged@example.invalid',
      role: 'admin',
      status: 'active',
      storeId: 'forged-store-id',
    }),
  });

  assert.equal(forgedRequest.status, 400);
  assert.equal((await forgedRequest.json()).error.code, 'VALIDATION_ERROR');
  assert.equal(users.has('forged-subject'), false);

  const validRequest = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ requestedRole: 'customer' }),
  });

  assert.equal(validRequest.status, 201);
  assert.deepEqual((await validRequest.json()).data, {
    name: 'Verified Token Name',
    email: 'verified-token@example.invalid',
    photoUrl: 'https://images.example.invalid/verified-token.jpg',
    deliveryAddress: null,
    role: 'customer',
    status: 'active',
  });
  assert.equal(users.has(subject), true);
  assert.equal(users.has('forged-subject'), false);
  assert.deepEqual(profiles.get(`backend-${subject}`), {
    name: 'Verified Token Name',
    email: 'verified-token@example.invalid',
    photoUrl: 'https://images.example.invalid/verified-token.jpg',
    deliveryAddress: null,
    role: 'customer',
    status: 'active',
  });
});

test('user profile routes require a verified bearer identity', async () => {
  const getResponse = await fetch(`${baseUrl}/api/v1/users/me`);
  const postResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestedRole: 'customer' }),
  });
  const patchResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Updated Name' }),
  });

  assert.equal(getResponse.status, 401);
  assert.equal(postResponse.status, 401);
  assert.equal(patchResponse.status, 401);
});

test('PATCH /api/v1/users/me updates only allowed profile fields for active users', async () => {
  const token = await createToken();
  const response = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      name: '  Updated Customer  ',
      photoUrl: 'https://images.example.invalid/profile.jpg',
    }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, {
    name: 'Updated Customer',
    email: 'customer@example.invalid',
    photoUrl: 'https://images.example.invalid/profile.jpg',
    deliveryAddress: null,
    role: 'customer',
    status: 'active',
  });

  const nameOnlyResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ name: 'Name Only Update' }),
  });

  assert.equal(nameOnlyResponse.status, 200);
  assert.deepEqual((await nameOnlyResponse.json()).data, {
    name: 'Name Only Update',
    email: 'customer@example.invalid',
    photoUrl: 'https://images.example.invalid/profile.jpg',
    deliveryAddress: null,
    role: 'customer',
    status: 'active',
  });

  const rejectedResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ name: 'Changed', role: 'admin' }),
  });

  assert.equal(rejectedResponse.status, 400);
  assert.equal((await rejectedResponse.json()).error.code, 'VALIDATION_ERROR');
  assert.equal(profiles.get('backend-user-1')?.role, 'customer');
  assert.equal(profiles.get('backend-user-1')?.name, 'Name Only Update');
});

test('PATCH /api/v1/users/me lets an active customer set and clear deliveryAddress', async () => {
  const token = await createToken();
  const expectedAddress = {
    recipientName: 'Receiver Name',
    phone: '+880123456789',
    address: '12 Grocery Road',
    city: 'Dhaka',
    area: 'Dhanmondi',
  };
  const setResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      deliveryAddress: {
        recipientName: '  Receiver Name  ',
        phone: '  +880123456789  ',
        address: '  12 Grocery Road  ',
        city: '  Dhaka  ',
        area: '  Dhanmondi  ',
      },
    }),
  });

  assert.equal(setResponse.status, 200);
  assert.deepEqual((await setResponse.json()).data.deliveryAddress, expectedAddress);

  const getResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(getResponse.status, 200);
  assert.deepEqual((await getResponse.json()).data.deliveryAddress, expectedAddress);

  const clearResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ deliveryAddress: null }),
  });
  assert.equal(clearResponse.status, 200);
  assert.equal((await clearResponse.json()).data.deliveryAddress, null);

  const getAfterClear = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal((await getAfterClear.json()).data.deliveryAddress, null);
});

test('PATCH /api/v1/users/me enforces deliveryAddress limits and customer-only access', async () => {
  const token = await createToken();
  const maxAddress = {
    recipientName: 'R'.repeat(100),
    phone: '1'.repeat(30),
    address: 'A'.repeat(300),
    city: 'C'.repeat(100),
    area: 'A'.repeat(100),
  };

  const maxResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ deliveryAddress: maxAddress }),
  });
  assert.equal(maxResponse.status, 200);
  assert.deepEqual((await maxResponse.json()).data.deliveryAddress, maxAddress);

  const tooLong = [
    ['recipientName', 'R'.repeat(101)],
    ['phone', '1'.repeat(31)],
    ['address', 'A'.repeat(301)],
    ['city', 'C'.repeat(101)],
    ['area', 'A'.repeat(101)],
  ] as const;
  for (const [field, value] of tooLong) {
    const response = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        deliveryAddress: { ...maxAddress, [field]: value },
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
  }

  const missingArea = {
    recipientName: 'Receiver',
    phone: '1234567890',
    address: '12 Grocery Road',
    city: 'Dhaka',
  };
  const invalidAddresses = [
    missingArea,
    { ...maxAddress, notes: 'Call on arrival' },
    { ...maxAddress, city: 'Dhaka\u0000' },
  ];
  for (const deliveryAddress of invalidAddresses) {
    const response = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ deliveryAddress }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
  }

  for (const subject of ['identity-manager', 'identity-admin']) {
    const nonCustomerToken = await createToken({ subject });
    for (const deliveryAddress of [maxAddress, null]) {
      const response = await fetch(`${baseUrl}/api/v1/users/me`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${nonCustomerToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ deliveryAddress }),
      });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).error.code, 'FORBIDDEN');
    }
  }

  const clearResponse = await fetch(`${baseUrl}/api/v1/users/me`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ deliveryAddress: null }),
  });
  assert.equal(clearResponse.status, 200);
  assert.equal((await clearResponse.json()).data.deliveryAddress, null);
});

test('PATCH /api/v1/users/me rejects pending and disabled users', async () => {
  for (const [subject, expectedCode] of [
    ['pending-manager', 'MANAGER_PENDING'],
    ['disabled-customer', 'USER_DISABLED'],
  ]) {
    const token = await createToken({ subject });
    const response = await fetch(`${baseUrl}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Must not change' }),
    });

    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, expectedCode);
  }
});

test('rejects a customer from an admin-only route', async () => {
  const token = await createToken();
  const response = await fetch(`${baseUrl}/admin-only`, {
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'FORBIDDEN');
});

test('active customer and admin identities pass their role guards', async () => {
  const customerToken = await createToken();
  const customerResponse = await fetch(`${baseUrl}/customer-only`, {
    headers: { authorization: `Bearer ${customerToken}` },
  });
  const adminToken = await createToken({ subject: 'identity-admin' });
  const adminResponse = await fetch(`${baseUrl}/admin-only`, {
    headers: { authorization: `Bearer ${adminToken}` },
  });

  assert.equal(customerResponse.status, 200);
  assert.equal(adminResponse.status, 200);
});

test('manager store access is limited to the assigned backend store', async () => {
  const token = await createToken({ subject: 'identity-manager' });
  const response = await fetch(`${baseUrl}/manager/stores/another-store`, {
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    method: 'GET',
  });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, 'FORBIDDEN');
});

test('manager store scope ignores client-supplied storeId values', async () => {
  const token = await createToken({ subject: 'identity-manager' });
  const response = await fetch(`${baseUrl}/manager/stores/assigned-store?storeId=another-store`, {
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { storeId: 'assigned-store' });
});
