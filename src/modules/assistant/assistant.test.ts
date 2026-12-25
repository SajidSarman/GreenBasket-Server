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
  ASSISTANT_CONTEXT_PRODUCT_LIMIT,
  ASSISTANT_MAX_MESSAGE_LENGTH,
  ASSISTANT_SYSTEM_INSTRUCTION,
  AssistantRateLimitedError,
  AssistantUnavailableError,
  buildAssistantCataloguePipeline,
  createAssistantService,
  extractCatalogueKeywords,
} from './assistant.service.js';
import type {
  AssistantCatalogueProduct,
  AssistantCatalogueQuery,
  AssistantCatalogueRepository,
} from './assistant.service.js';
import {
  GeminiProviderError,
  GeminiRateLimitError,
  createGeminiClient,
  extractGeminiOutputText,
} from './gemini.client.js';
import type { GeminiGenerateInput, GeminiAssistantProvider } from './gemini.client.js';

const customerOneId = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const customerTwoId = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const managerId = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const adminId = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const disabledCustomerId = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const storeId = '111111111111111111111111';

const catalogueProduct: AssistantCatalogueProduct = {
  name: 'Fresh Apples',
  description: 'Local red apples',
  unit: 'kg',
  price: 12000,
  discountPrice: 10000,
  stock: 12,
  storeName: 'GreenBasket Market',
  categoryName: 'Vegetables & Fruits',
};

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let provider: FakeGeminiProvider;
let repository: FakeCatalogueRepository;

class FakeGeminiProvider implements GeminiAssistantProvider {
  calls: GeminiGenerateInput[] = [];
  nextError: Error | null = null;
  nextText = 'Fresh Apples are available.';

  reset(): void {
    this.calls = [];
    this.nextError = null;
    this.nextText = 'Fresh Apples are available.';
  }

  async generateText(input: GeminiGenerateInput): Promise<string> {
    this.calls.push({ ...input });
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      throw error;
    }
    return this.nextText;
  }
}

class FakeCatalogueRepository implements AssistantCatalogueRepository {
  queries: AssistantCatalogueQuery[] = [];
  products: AssistantCatalogueProduct[] = [catalogueProduct];

  reset(): void {
    this.queries = [];
    this.products = [catalogueProduct];
  }

  async listAvailableProducts(
    query: AssistantCatalogueQuery,
  ): Promise<AssistantCatalogueProduct[]> {
    this.queries.push({ keywords: [...query.keywords], limit: query.limit });
    return this.products.map((product) => ({ ...product }));
  }
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({ role: 'admin', userId: 'untrusted-user-id' })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'assistant-test-key' })
    .setIssuer(authBaseUrl)
    .setAudience(authBaseUrl)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('1m')
    .sign(privateKey);
}

async function request(
  path: string,
  subject: string,
  body: unknown,
  targetBaseUrl = baseUrl,
): Promise<Response> {
  const token = await createToken(subject);
  return fetch(`${targetBaseUrl}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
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
    assistantService: createAssistantService({
      provider,
      catalogueRepository: repository,
    }),
    ...overrides,
  });
  const server = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Assistant API test server did not bind to a TCP address.');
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
  provider = new FakeGeminiProvider();
  provider.reset();
  repository = new FakeCatalogueRepository();
  repository.reset();

  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'assistant-test-key';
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
    ['identity-disabled', {
      id: disabledCustomerId,
      email: 'disabled@example.invalid',
      role: 'customer',
      status: 'disabled',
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

test('keyword extraction is bounded and stop words are ignored', () => {
  assert.deepEqual(
    extractCatalogueKeywords('Which affordable apples are available today?'),
    ['apples'],
  );
  const manyWords = extractCatalogueKeywords(
    'one two three four five six seven eight nine ten eleven twelve',
  );
  assert.equal(manyWords.length, 8);
  assert.deepEqual(manyWords, [
    'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
  ]);
});

test('catalogue pipeline restricts results to active, in-stock public products', () => {
  const pipeline = buildAssistantCataloguePipeline({
    keywords: ['apple', 'a.*'],
    limit: 500,
  });
  const firstStage = pipeline[0] as { $match: Record<string, unknown> };
  assert.deepEqual(firstStage.$match, {
    isActive: true,
    stock: { $gt: 0 },
  });

  const lookups = (
    pipeline as unknown as Array<{
      $lookup?: { pipeline: Array<Record<string, unknown>> };
    }>
  ).flatMap((stage) => (stage.$lookup ? [stage.$lookup] : []));
  assert.equal(lookups.length, 2);
  assert.deepEqual(lookups[0]?.pipeline[0], { $match: { status: 'active' } });
  assert.deepEqual(lookups[1]?.pipeline[0], { $match: { isActive: true } });

  const keywordStage = pipeline.find(
    (stage) =>
      '$match' in stage &&
      '$or' in (stage as { $match: Record<string, unknown> }).$match,
  ) as { $match: { $or: Array<{ name: RegExp }> } };
  assert.ok(keywordStage);
  assert.equal(keywordStage.$match.$or[0]?.name.source, 'apple|a\\.\\*');
  assert.equal(keywordStage.$match.$or[0]?.name.flags, 'i');

  const limitStage = pipeline.find((stage) => '$limit' in stage);
  assert.deepEqual(limitStage, { $limit: 100 });
});

test('Gemini client uses the Interactions API and extracts text safely', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(
      JSON.stringify({
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: 'Apples are BDT 120.00 per kg.' }],
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const client = createGeminiClient({
    apiKey: 'gemini_test_key',
    model: 'gemini-helium',
    fetchImpl: fakeFetch,
  });

  const answer = await client.generateText({
    systemInstruction: ASSISTANT_SYSTEM_INSTRUCTION,
    prompt: 'CATALOGUE_JSON\n[]\n\nCUSTOMER_MESSAGE_JSON\n"hello"',
  });
  assert.equal(answer, 'Apples are BDT 120.00 per kg.');
  assert.equal(
    capturedUrl,
    'https://generativelanguage.googleapis.com/v1beta/interactions',
  );
  assert.equal(capturedInit?.method, 'POST');
  const headers = new Headers(capturedInit?.headers);
  assert.equal(headers.get('x-goog-api-key'), 'gemini_test_key');
  assert.equal(headers.get('api-revision'), '2026-05-20');
  assert.equal(headers.get('content-type'), 'application/json');
  const requestBody = JSON.parse(String(capturedInit?.body));
  assert.equal(requestBody.model, 'gemini-helium');
  assert.equal(requestBody.system_instruction, ASSISTANT_SYSTEM_INSTRUCTION);
  assert.equal(requestBody.input, 'CATALOGUE_JSON\n[]\n\nCUSTOMER_MESSAGE_JSON\n"hello"');
  assert.equal(requestBody.store, false);
  assert.equal(requestBody.generation_config.max_output_tokens, 1024);

  assert.equal(
    extractGeminiOutputText({ status: 'completed', output_text: 'Fallback text' }),
    'Fallback text',
  );
  assert.equal(extractGeminiOutputText({ steps: [] }), '');

  const rateLimitedFetch = (async () =>
    new Response('{}', {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': '12' },
    })) as typeof fetch;
  await assert.rejects(
    createGeminiClient({
      apiKey: 'gemini_test_key',
      model: 'gemini-helium',
      fetchImpl: rateLimitedFetch,
    }).generateText({ systemInstruction: 'system', prompt: 'prompt' }),
    (error: unknown) =>
      error instanceof GeminiRateLimitError && error.retryAfterSeconds === 12,
  );

  const failedStatusFetch = (async () =>
    new Response(
      JSON.stringify({ status: 'failed', steps: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  await assert.rejects(
    createGeminiClient({
      apiKey: 'gemini_test_key',
      model: 'gemini-helium',
      fetchImpl: failedStatusFetch,
    }).generateText({ systemInstruction: 'system', prompt: 'prompt' }),
    GeminiProviderError,
  );
});

test('assistant answers active customers using only bounded catalogue context', async () => {
  provider.reset();
  repository.reset();

  const response = await request(
    '/api/v1/assistant/chat',
    'identity-customer-one',
    { message: 'Which affordable apples are available?' },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, {
    success: true,
    data: { answer: 'Fresh Apples are available.' },
  });

  assert.deepEqual(repository.queries, [
    { keywords: ['apples'], limit: ASSISTANT_CONTEXT_PRODUCT_LIMIT },
  ]);
  assert.equal(provider.calls.length, 1);
  const call = provider.calls[0];
  assert.ok(call);
  assert.equal(call.systemInstruction, ASSISTANT_SYSTEM_INSTRUCTION);
  assert.ok(call.systemInstruction.includes('Never invent products'));
  assert.ok(call.systemInstruction.includes('cannot place orders'));
  assert.ok(call.prompt.includes('"name":"Fresh Apples"'));
  assert.ok(call.prompt.includes('"price":"BDT 120.00"'));
  assert.ok(call.prompt.includes('"discountPrice":"BDT 100.00"'));
  assert.ok(call.prompt.includes('"stock":12'));
  assert.ok(call.prompt.includes('CUSTOMER_MESSAGE_JSON'));
  assert.ok(call.prompt.includes('"Which affordable apples are available?"'));

  const serializedResponse = JSON.stringify(body);
  assert.ok(!serializedResponse.includes('CATALOGUE_JSON'));
  assert.ok(!serializedResponse.includes('gemini'));
});

test('assistant rejects invalid requests and non-customer roles', async () => {
  provider.reset();
  repository.reset();

  const invalidBodies: unknown[] = [
    {},
    { message: '' },
    { message: '   ' },
    { message: 'hello', price: 1 },
    { message: 'x'.repeat(ASSISTANT_MAX_MESSAGE_LENGTH + 1) },
    { message: 'bad\u0000message' },
    { message: 123 },
  ];
  for (const body of invalidBodies) {
    const response = await request(
      '/api/v1/assistant/chat',
      'identity-customer-two',
      body,
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
  }

  const manager = await request('/api/v1/assistant/chat', 'identity-manager', {
    message: 'Show apples',
  });
  assert.equal(manager.status, 403);
  assert.equal((await manager.json()).error.code, 'FORBIDDEN');

  const admin = await request('/api/v1/assistant/chat', 'identity-admin', {
    message: 'Show apples',
  });
  assert.equal(admin.status, 403);
  assert.equal((await admin.json()).error.code, 'FORBIDDEN');

  const disabled = await request('/api/v1/assistant/chat', 'identity-disabled', {
    message: 'Show apples',
  });
  assert.equal(disabled.status, 403);
  assert.equal((await disabled.json()).error.code, 'USER_DISABLED');

  assert.equal(provider.calls.length, 0);
  assert.equal(repository.queries.length, 0);
});

test('assistant maps provider failures and rate limits to predictable responses', async () => {
  provider.reset();
  repository.reset();

  provider.nextError = new GeminiProviderError();
  const unavailable = await request(
    '/api/v1/assistant/chat',
    'identity-customer-one',
    { message: 'Show apples' },
  );
  assert.equal(unavailable.status, 503);
  const unavailableBody = await unavailable.json();
  assert.equal(unavailableBody.error.code, 'ASSISTANT_UNAVAILABLE');
  assert.ok(!JSON.stringify(unavailableBody).includes('gemini'));

  provider.nextError = new GeminiRateLimitError(15);
  const rateLimited = await request(
    '/api/v1/assistant/chat',
    'identity-customer-one',
    { message: 'Show apples' },
  );
  assert.equal(rateLimited.status, 429);
  assert.equal(rateLimited.headers.get('retry-after'), '15');
  assert.equal((await rateLimited.json()).error.code, 'RATE_LIMITED');

  provider.nextText = '   ';
  const emptyAnswer = await request(
    '/api/v1/assistant/chat',
    'identity-customer-one',
    { message: 'Show apples' },
  );
  assert.equal(emptyAnswer.status, 503);
  assert.equal((await emptyAnswer.json()).error.code, 'ASSISTANT_UNAVAILABLE');

  const service = createAssistantService({
    provider: {
      async generateText() {
        throw new GeminiRateLimitError();
      },
    },
    catalogueRepository: repository,
  });
  await assert.rejects(
    service.chat('Show apples'),
    AssistantRateLimitedError,
  );
  const unavailableService = createAssistantService({
    provider: {
      async generateText() {
        throw new Error('unexpected provider failure');
      },
    },
    catalogueRepository: repository,
  });
  await assert.rejects(
    unavailableService.chat('Show apples'),
    AssistantUnavailableError,
  );
});

test('assistant rate limit is applied per authenticated customer', async () => {
  provider.reset();
  repository.reset();
  const started = await startTestApi({
    assistantRateLimiter: createRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      now: () => 1_000_000,
    }),
  });
  try {
    for (let index = 0; index < 2; index += 1) {
      const allowed = await request(
        '/api/v1/assistant/chat',
        'identity-customer-one',
        { message: 'Show apples' },
        started.url,
      );
      assert.equal(allowed.status, 200);
    }
    const blocked = await request(
      '/api/v1/assistant/chat',
      'identity-customer-one',
      { message: 'Show apples' },
      started.url,
    );
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal((await blocked.json()).error.code, 'RATE_LIMITED');

    const otherCustomer = await request(
      '/api/v1/assistant/chat',
      'identity-customer-two',
      { message: 'Show apples' },
      started.url,
    );
    assert.equal(otherCustomer.status, 200);
  } finally {
    await closeServer(started.server);
  }
});
