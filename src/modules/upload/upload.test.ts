import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type { AppOptions } from '../../app.js';
import { createRateLimiter } from '../../utils/rateLimiter.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';
import {
  ImageProviderError,
  ImageProviderRateLimitError,
  createImgbbClient,
} from './imgbb.client.js';
import type {
  ImageProviderUploadInput,
  ImageProviderUploadResult,
  ImageUploadProvider,
} from './imgbb.client.js';
import {
  MAX_IMAGE_SIZE_BYTES,
  createImageUploadService,
  detectImageMime,
  parseImageMultipart,
} from './upload.service.js';

const managerId = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const adminId = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const customerId = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const storeId = '111111111111111111111111';

const pngBytes = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const webpBytes = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1');

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let provider: FakeImageProvider;

class FakeImageProvider implements ImageUploadProvider {
  calls: ImageProviderUploadInput[] = [];
  nextError: Error | null = null;
  result: ImageProviderUploadResult = {
    url: 'https://i.ibb.co/test/product.png',
    displayUrl: 'https://i.ibb.co/test/product-display.png',
    width: 640,
    height: 480,
  };

  reset(): void {
    this.calls = [];
    this.nextError = null;
    this.result = {
      url: 'https://i.ibb.co/test/product.png',
      displayUrl: 'https://i.ibb.co/test/product-display.png',
      width: 640,
      height: 480,
    };
  }

  async uploadImage(input: ImageProviderUploadInput): Promise<ImageProviderUploadResult> {
    this.calls.push({ ...input });
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      throw error;
    }
    return { ...this.result };
  }
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'upload-test-key' })
    .setIssuer(authBaseUrl)
    .setAudience(authBaseUrl)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(privateKey);
}

async function request(
  path: string,
  subject: string | null,
  options: RequestInit = {},
  targetBaseUrl = baseUrl,
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (subject) {
    const token = await createToken(subject);
    headers.set('authorization', `Bearer ${token}`);
  }
  return fetch(`${targetBaseUrl}${path}`, { ...options, headers });
}

function imageForm(
  bytes: Buffer,
  declaredType: string,
  fileName = 'product.bin',
): FormData {
  const form = new FormData();
  form.append(
    'image',
    new Blob([new Uint8Array(bytes)], { type: declaredType }),
    fileName,
  );
  return form;
}

async function startTestApi(
  overrides: Partial<Omit<AppOptions, 'authBaseUrl'>> = {},
): Promise<{
  server: Server;
  url: string;
}> {
  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    uploadService: createImageUploadService({ provider }),
    ...overrides,
  });
  const server = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Upload API test server did not bind to a TCP address.');
  }
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

before(async () => {
  provider = new FakeImageProvider();
  provider.reset();

  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'upload-test-key';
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
    ['identity-manager', {
      id: managerId,
      email: 'manager@example.invalid',
      role: 'manager',
      status: 'active',
      storeId,
    }],
    ['identity-admin', {
      id: adminId,
      email: 'admin@example.invalid',
      role: 'admin',
      status: 'active',
    }],
    ['identity-customer', {
      id: customerId,
      email: 'customer@example.invalid',
      role: 'customer',
      status: 'active',
    }],
  ]);

  const started = await startTestApi();
  apiServer = started.server;
  baseUrl = started.url;
});

after(async () => {
  await closeServer(apiServer);
  await closeServer(authServer);
});

test('detects allowed image signatures and rejects unsupported bytes', () => {
  assert.equal(detectImageMime(pngBytes), 'image/png');
  assert.equal(detectImageMime(jpegBytes), 'image/jpeg');
  assert.equal(detectImageMime(gifBytes), 'image/gif');
  assert.equal(detectImageMime(webpBytes), 'image/webp');
  assert.equal(detectImageMime(Buffer.from('not an image')), null);
});

test('multipart parsing requires one image field and preserves declared type', () => {
  const boundary = 'upload-test-boundary';
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\n` +
        'Content-Disposition: form-data; name="image"; filename="product.png"\r\n' +
        'Content-Type: image/png\r\n\r\n',
    ),
    pngBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const parsed = parseImageMultipart(`multipart/form-data; boundary=${boundary}`, body);
  assert.equal(parsed.declaredMimeType, 'image/png');
  assert.equal(parsed.fileName, 'product.png');
  assert.deepEqual(parsed.data, pngBytes);

  assert.throws(() =>
    parseImageMultipart(
      'application/json',
      Buffer.from('{}'),
    ),
  );

  const wrongFieldBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\n` +
        'Content-Disposition: form-data; name="file"; filename="product.png"\r\n' +
        'Content-Type: image/png\r\n\r\n',
    ),
    pngBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  assert.throws(() =>
    parseImageMultipart(`multipart/form-data; boundary=${boundary}`, wrongFieldBody),
  );
});

test('ImgBB client sends the server key and base64 image and validates safe URLs', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(
      JSON.stringify({
        success: true,
        status: 200,
        data: {
          url: 'https://i.ibb.co/test/upload.png',
          display_url: 'https://i.ibb.co/test/upload-display.png',
          width: 320,
          height: '240',
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const client = createImgbbClient({
    apiKey: 'imgbb_test_key',
    fetchImpl: fakeFetch,
  });

  const uploaded = await client.uploadImage({
    data: pngBytes,
    mimeType: 'image/png',
    fileName: 'product.png',
  });
  assert.equal(capturedUrl, 'https://api.imgbb.com/1/upload');
  assert.equal(capturedInit?.method, 'POST');
  const body = new URLSearchParams(String(capturedInit?.body));
  assert.equal(body.get('key'), 'imgbb_test_key');
  assert.equal(body.get('image'), pngBytes.toString('base64'));
  assert.equal(body.get('name'), 'product.png');
  assert.deepEqual(uploaded, {
    url: 'https://i.ibb.co/test/upload.png',
    displayUrl: 'https://i.ibb.co/test/upload-display.png',
    width: 320,
    height: 240,
  });

  const unsafeFetch = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: { url: 'javascript:alert(1)', display_url: 'https://i.ibb.co/x' },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  await assert.rejects(
    createImgbbClient({ apiKey: 'key', fetchImpl: unsafeFetch }).uploadImage({
      data: pngBytes,
      mimeType: 'image/png',
    }),
    ImageProviderError,
  );

  const rateLimitedFetch = (async () =>
    new Response('{}', {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '45' },
    })) as typeof fetch;
  await assert.rejects(
    createImgbbClient({ apiKey: 'key', fetchImpl: rateLimitedFetch }).uploadImage({
      data: pngBytes,
      mimeType: 'image/png',
    }),
    (error: unknown) =>
      error instanceof ImageProviderRateLimitError &&
      error.retryAfterSeconds === 45,
  );
});

test('managers and admins can upload an image through the server', async () => {
  provider.reset();

  const managerResponse = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    body: imageForm(pngBytes, 'image/png', 'product.png'),
  });
  assert.equal(managerResponse.status, 200);
  const managerBody = await managerResponse.json();
  assert.deepEqual(managerBody, {
    success: true,
    data: {
      url: 'https://i.ibb.co/test/product.png',
      displayUrl: 'https://i.ibb.co/test/product-display.png',
      width: 640,
      height: 480,
      size: pngBytes.byteLength,
      mimeType: 'image/png',
    },
  });
  assert.equal(provider.calls.length, 1);
  assert.deepEqual(provider.calls[0]?.data, pngBytes);
  assert.equal(provider.calls[0]?.mimeType, 'image/png');
  assert.equal(provider.calls[0]?.fileName, 'product.png');

  const adminResponse = await request('/api/v1/uploads/image', 'identity-admin', {
    method: 'POST',
    body: imageForm(jpegBytes, 'image/jpeg', 'photo.jpg'),
  });
  assert.equal(adminResponse.status, 200);
  assert.equal((await adminResponse.json()).data.mimeType, 'image/jpeg');
  assert.equal(provider.calls.length, 2);
});

test('upload route rejects unauthenticated users, customers, and non-image bytes', async () => {
  provider.reset();

  const unauthenticated = await request('/api/v1/uploads/image', null, {
    method: 'POST',
    body: imageForm(pngBytes, 'image/png'),
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal((await unauthenticated.json()).error.code, 'UNAUTHENTICATED');

  const customerResponse = await request('/api/v1/uploads/image', 'identity-customer', {
    method: 'POST',
    body: imageForm(pngBytes, 'image/png'),
  });
  assert.equal(customerResponse.status, 403);
  assert.equal((await customerResponse.json()).error.code, 'FORBIDDEN');

  const wrongType = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    body: imageForm(Buffer.from('<svg>not allowed</svg>'), 'image/svg+xml'),
  });
  assert.equal(wrongType.status, 400);
  assert.equal((await wrongType.json()).error.code, 'UNSUPPORTED_IMAGE_TYPE');

  const mismatchedType = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    body: imageForm(pngBytes, 'image/jpeg'),
  });
  assert.equal(mismatchedType.status, 400);
  assert.equal((await mismatchedType.json()).error.code, 'UNSUPPORTED_IMAGE_TYPE');

  const missingImage = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ image: 'https://evil.example.invalid/image.png' }),
  });
  assert.equal(missingImage.status, 400);
  assert.equal((await missingImage.json()).error.code, 'VALIDATION_ERROR');
  assert.equal(provider.calls.length, 0);
});

test('upload route enforces the 4 MB limit and maps provider failures safely', async () => {
  provider.reset();
  assert.equal(MAX_IMAGE_SIZE_BYTES, 4 * 1024 * 1024);

  const oversized = Buffer.alloc(MAX_IMAGE_SIZE_BYTES + 1);
  pngBytes.copy(oversized);
  const tooLarge = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    body: imageForm(oversized, 'image/png'),
  });
  assert.equal(tooLarge.status, 413);
  const tooLargeBody = await tooLarge.json();
  assert.equal(tooLargeBody.error.code, 'PAYLOAD_TOO_LARGE');
  assert.match(tooLargeBody.error.message, /4 MB/);
  assert.equal(provider.calls.length, 0);

  provider.nextError = new ImageProviderError();
  const unavailable = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    body: imageForm(pngBytes, 'image/png'),
  });
  assert.equal(unavailable.status, 503);
  const unavailableBody = await unavailable.json();
  assert.equal(unavailableBody.error.code, 'IMAGE_UPLOAD_FAILED');
  assert.ok(!JSON.stringify(unavailableBody).includes('imgbb'));

  provider.nextError = new ImageProviderRateLimitError(30);
  const rateLimited = await request('/api/v1/uploads/image', 'identity-manager', {
    method: 'POST',
    body: imageForm(pngBytes, 'image/png'),
  });
  assert.equal(rateLimited.status, 429);
  assert.equal(rateLimited.headers.get('retry-after'), '30');
  assert.equal((await rateLimited.json()).error.code, 'RATE_LIMITED');
});

test('upload rate limit is applied per authenticated user', async () => {
  provider.reset();
  const started = await startTestApi({
    uploadRateLimiter: createRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      now: () => 1_000_000,
    }),
  });
  try {
    for (let index = 0; index < 2; index += 1) {
      const allowed = await request(
        '/api/v1/uploads/image',
        'identity-manager',
        {
          method: 'POST',
          body: imageForm(pngBytes, 'image/png'),
        },
        started.url,
      );
      assert.equal(allowed.status, 200);
    }
    const blocked = await request(
      '/api/v1/uploads/image',
      'identity-manager',
      {
        method: 'POST',
        body: imageForm(pngBytes, 'image/png'),
      },
      started.url,
    );
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal((await blocked.json()).error.code, 'RATE_LIMITED');

    const otherUser = await request(
      '/api/v1/uploads/image',
      'identity-admin',
      {
        method: 'POST',
        body: imageForm(pngBytes, 'image/png'),
      },
      started.url,
    );
    assert.equal(otherUser.status, 200);
  } finally {
    await closeServer(started.server);
  }
});
