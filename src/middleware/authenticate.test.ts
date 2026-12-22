import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createAuthenticate } from './authenticate.js';
import type { AuthenticatedUserRecord } from '../modules/user/user.types.js';
import { sendSuccess } from '../utils/apiResponse.js';

let server: Server;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;

before(async () => {
  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'test-key';
  publicJwk.alg = 'EdDSA';
  publicJwk.use = 'sig';

  users = new Map([
    ['identity-user-1', { id: 'backend-user-1', role: 'customer', status: 'active' }],
  ]);

  const testApp = express();
  testApp.get('/api/auth/jwks', (_req, res) => res.json({ keys: [publicJwk] }));
  server = await new Promise<Server>((resolve) => {
    const listeningServer = testApp.listen(0, () => resolve(listeningServer));
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Authentication test server did not bind to a TCP address.');
  }

  baseUrl = `http://127.0.0.1:${address.port}`;

  testApp.get(
    '/protected',
    createAuthenticate({
      authBaseUrl: baseUrl,
      findUserBySubject: async (subject) => users.get(subject) ?? null,
    }),
    (req, res) => sendSuccess(res, req.authUser),
  );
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
} = {}): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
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
  users.set('pending-manager', {
    id: 'backend-manager',
    role: 'manager',
    status: 'pending',
  });
  users.set('disabled-customer', {
    id: 'backend-disabled',
    role: 'customer',
    status: 'disabled',
  });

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
