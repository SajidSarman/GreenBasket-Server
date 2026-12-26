import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../app.js';
import type { AuthenticatedUserRecord } from '../user/user.types.js';
import type { OrderTotals } from '../order/order.model.js';
import { StripeSessionUnavailableError } from '../order/order.service.js';
import type {
  PaymentOrderInfo,
  PaymentRepository,
  PaymentTransaction,
  PaymentView,
  SaveCheckoutPaymentInput,
} from './payment.service.js';
import {
  CHECKOUT_SESSION_TTL_SECONDS,
  PaymentOrderAlreadyPaidError,
  createPaymentService,
} from './payment.service.js';
import {
  StripeSignatureError,
  constructStripeEvent,
  createStripeClient,
} from './stripe.client.js';
import type {
  StripeCheckoutSessionRequest,
  StripeProvider,
  StripeSessionExpirationResult,
} from './stripe.client.js';
import { createRateLimiter } from '../../utils/rateLimiter.js';

const customerOneId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const customerTwoId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const managerId = 'cccccccccccccccccccccccc';
const adminId = 'dddddddddddddddddddddddd';
const customerOneEmail = 'customer.one@example.invalid';
const customerTwoEmail = 'customer.two@example.invalid';
const storeId = '111111111111111111111111';
const orderOneId = '444444444444444444444444';
const orderTwoId = '666666666666666666666666';
const productOneId = '333333333333333333333333';
const productTwoId = '555555555555555555555555';
const webhookSecret = 'whsec_test_secret_for_payment_tests';

let authServer: Server;
let apiServer: Server;
let authBaseUrl: string;
let baseUrl: string;
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let users: Map<string, AuthenticatedUserRecord>;
let repository: FakePaymentRepository;
let stripeProvider: FakeStripeProvider;
let paymentService: ReturnType<typeof createPaymentService>;

function clonePayment(payment: PaymentView): PaymentView {
  return {
    ...payment,
    paidAt: payment.paidAt ? new Date(payment.paidAt) : null,
    createdAt: new Date(payment.createdAt),
    updatedAt: new Date(payment.updatedAt),
  };
}

function cloneOrder(order: PaymentOrderInfo): PaymentOrderInfo {
  return {
    ...order,
    items: order.items.map((item) => ({ ...item })),
    totals: { ...order.totals },
  };
}

function makeOrder(overrides: Partial<PaymentOrderInfo> = {}): PaymentOrderInfo {
  const totals: OrderTotals = {
    subtotal: 6000,
    discount: 1000,
    deliveryFee: 6000,
    total: 11000,
    currency: 'BDT',
  };
  return {
    id: orderOneId,
    orderNumber: 'GB-2026-ORDERONE000000000001',
    customerId: customerOneId,
    storeId,
    paymentMethod: 'stripe',
    paymentStatus: 'unpaid',
    status: 'pending',
    items: [
      {
        productId: productOneId,
        productName: 'Apples',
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
    ],
    totals,
    ...overrides,
  };
}

class FakePaymentRepository implements PaymentRepository {
  orders = new Map<string, PaymentOrderInfo>();
  payments = new Map<string, PaymentView>();
  products = new Map<string, number>();
  events = new Set<string>();
  restoreCalls = 0;
  markPaidCalls = 0;
  nextPaymentId = 1;
  failNextTransaction = false;
  failEventCleanup = false;

  reset(): void {
    this.orders = new Map();
    this.payments = new Map();
    this.products = new Map([
      [productOneId, 8],
      [productTwoId, 19],
    ]);
    this.events = new Set();
    this.restoreCalls = 0;
    this.markPaidCalls = 0;
    this.nextPaymentId = 1;
    this.failNextTransaction = false;
    this.failEventCleanup = false;
  }

  seedOrder(order: PaymentOrderInfo = makeOrder()): void {
    this.orders.set(order.id, cloneOrder(order));
  }

  async findCustomerOrder(orderId: string, customerId: string): Promise<PaymentOrderInfo | null> {
    const order = this.orders.get(orderId);
    return order && order.customerId === customerId ? cloneOrder(order) : null;
  }

  async findPaymentByOrderId(orderId: string): Promise<PaymentView | null> {
    for (const payment of this.payments.values()) {
      if (payment.orderId === orderId) return clonePayment(payment);
    }
    return null;
  }

  async saveCheckoutPayment(input: SaveCheckoutPaymentInput): Promise<PaymentView> {
    let existing: PaymentView | undefined;
    for (const payment of this.payments.values()) {
      if (payment.orderId === input.orderId) existing = payment;
    }
    if (existing?.paymentStatus === 'paid') throw new PaymentOrderAlreadyPaidError();
    const now = new Date('2026-12-23T00:00:00.000Z');
    const payment: PaymentView = {
      id: existing?.id ?? this.nextPaymentId.toString(16).padStart(24, '0'),
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      customerId: input.customerId,
      storeId: input.storeId,
      paymentMethod: input.paymentMethod,
      provider: 'stripe',
      providerReference: input.providerReference,
      amount: input.amount,
      currency: input.currency,
      paymentStatus: 'unpaid',
      paidAt: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (!existing) this.nextPaymentId += 1;
    this.payments.set(payment.id, payment);
    return clonePayment(payment);
  }

  async claimEvent(eventId: string): Promise<boolean> {
    if (this.events.has(eventId)) return false;
    this.events.add(eventId);
    return true;
  }

  async releaseEvent(eventId: string): Promise<void> {
    if (this.failEventCleanup) throw new Error('Simulated event cleanup failure.');
    this.events.delete(eventId);
  }

  async withTransaction<T>(work: (transaction: PaymentTransaction) => Promise<T>): Promise<T> {
    if (this.failNextTransaction) {
      this.failNextTransaction = false;
      throw new Error('Transient webhook processing failure.');
    }
    return work(this.transaction());
  }

  private transaction(): PaymentTransaction {
    return {
      async findPaymentByProviderReference(providerReference) {
        for (const payment of repository.payments.values()) {
          if (payment.providerReference === providerReference) return clonePayment(payment);
        }
        return null;
      },
      async findPaymentByOrderId(orderId) {
        for (const payment of repository.payments.values()) {
          if (payment.orderId === orderId) return clonePayment(payment);
        }
        return null;
      },
      async findOrderById(orderId) {
        const order = repository.orders.get(orderId);
        return order ? cloneOrder(order) : null;
      },
      async markPaymentPaid(paymentId, paidAt) {
        const payment = repository.payments.get(paymentId);
        if (!payment || payment.paymentStatus !== 'unpaid') return false;
        payment.paymentStatus = 'paid';
        payment.paidAt = paidAt;
        payment.updatedAt = new Date(paidAt);
        repository.markPaidCalls += 1;
        return true;
      },
      async markOrderPaid(orderId) {
        const order = repository.orders.get(orderId);
        if (
          !order ||
          order.paymentMethod !== 'stripe' ||
          order.paymentStatus !== 'unpaid' ||
          order.status === 'cancelled'
        ) {
          return false;
        }
        order.paymentStatus = 'paid';
        return true;
      },
      async cancelUnpaidStripeOrder(orderId) {
        const order = repository.orders.get(orderId);
        if (
          !order ||
          order.paymentMethod !== 'stripe' ||
          order.paymentStatus !== 'unpaid' ||
          order.status === 'cancelled'
        ) {
          return null;
        }
        order.status = 'cancelled';
        return cloneOrder(order);
      },
      async restoreStock(items) {
        repository.restoreCalls += 1;
        for (const item of items) {
          const stock = repository.products.get(item.productId);
          if (stock === undefined) throw new Error('Test product is missing.');
          repository.products.set(item.productId, stock + item.quantity);
        }
      },
    };
  }
}

class FakeStripeProvider implements StripeProvider {
  createdRequests: StripeCheckoutSessionRequest[] = [];
  expireCalls: string[] = [];
  nextSessionNumber = 1;
  createError: Error | null = null;
  expireResult: StripeSessionExpirationResult | Error = {
    status: 'expired',
    paymentStatus: 'unpaid',
  };

  reset(): void {
    this.createdRequests = [];
    this.expireCalls = [];
    this.nextSessionNumber = 1;
    this.createError = null;
    this.expireResult = { status: 'expired', paymentStatus: 'unpaid' };
  }

  async createCheckoutSession(input: StripeCheckoutSessionRequest) {
    this.createdRequests.push({ ...input });
    if (this.createError) throw this.createError;
    const sessionNumber = this.nextSessionNumber;
    this.nextSessionNumber += 1;
    return {
      id: `cs_test_${sessionNumber}`,
      url: `https://checkout.stripe.test/session/${sessionNumber}`,
    };
  }

  async expireCheckoutSession(sessionId: string) {
    this.expireCalls.push(sessionId);
    if (this.expireResult instanceof Error) throw this.expireResult;
    return { ...this.expireResult };
  }
}

function createToken(subject: string): Promise<string> {
  return new SignJWT({
    role: 'admin',
    userId: 'untrusted-user-id',
    email: 'token-supplied@example.invalid',
  })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'payment-test-key' })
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

function signPayload(
  payload: string,
  secret = webhookSecret,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

async function postWebhook(payload: string, signature?: string): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (signature !== undefined) headers['stripe-signature'] = signature;
  return fetch(`${baseUrl}/api/v1/webhooks/stripe`, {
    method: 'POST',
    headers,
    body: payload,
  });
}

function completedEvent(eventId: string, sessionId: string) {
  return {
    id: eventId,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: sessionId,
        status: 'complete',
        payment_status: 'paid',
        amount_total: 11000,
        currency: 'bdt',
        metadata: { orderId: orderOneId },
      },
    },
  };
}

function expiredEvent(eventId: string, sessionId: string) {
  return {
    id: eventId,
    type: 'checkout.session.expired',
    data: {
      object: {
        id: sessionId,
        status: 'expired',
        payment_status: 'unpaid',
        metadata: { orderId: orderOneId },
      },
    },
  };
}

before(async () => {
  repository = new FakePaymentRepository();
  repository.reset();
  stripeProvider = new FakeStripeProvider();
  stripeProvider.reset();

  const { privateKey: signingKey, publicKey } = await generateKeyPair('EdDSA');
  privateKey = signingKey;
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = 'payment-test-key';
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
      email: customerOneEmail,
      role: 'customer',
      status: 'active',
    }],
    ['identity-customer-two', {
      id: customerTwoId,
      email: customerTwoEmail,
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
  ]);

  paymentService = createPaymentService({
    repository,
    stripe: stripeProvider,
    webhookSecret,
    authBaseUrl,
    now: () => new Date('2026-12-23T00:00:00.000Z'),
  });
  const apiApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    paymentService,
  });
  apiServer = await new Promise<Server>((resolve) => {
    const listeningServer = apiApp.listen(0, () => resolve(listeningServer));
  });
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') {
    throw new Error('Payment API test server did not bind to a TCP address.');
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

test('webhook signature verification accepts valid signatures and rejects tampering or stale timestamps', () => {
  const payload = JSON.stringify(completedEvent('evt_unit_1', 'cs_test_1'));
  const timestamp = 1_700_000_000;
  const validHeader = signPayload(payload, webhookSecret, timestamp);

  const event = constructStripeEvent(payload, validHeader, webhookSecret, {
    nowSeconds: timestamp,
  }) as { id: string; type: string };
  assert.equal(event.id, 'evt_unit_1');
  assert.equal(event.type, 'checkout.session.completed');

  assert.throws(
    () => constructStripeEvent(`${payload} `, validHeader, webhookSecret, {
      nowSeconds: timestamp,
    }),
    StripeSignatureError,
  );
  assert.throws(
    () => constructStripeEvent(payload, signPayload(payload, 'whsec_wrong', timestamp), webhookSecret, {
      nowSeconds: timestamp,
    }),
    StripeSignatureError,
  );
  assert.throws(
    () => constructStripeEvent(payload, validHeader, webhookSecret, {
      nowSeconds: timestamp + 301,
    }),
    StripeSignatureError,
  );
});

test('checkout requires an active customer and enforces a per-customer rate limit', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();

  const anonymous = await fetch(`${baseUrl}/api/v1/payments/stripe/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: orderOneId }),
  });
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).error.code, 'UNAUTHENTICATED');

  for (const subject of ['identity-manager', 'identity-admin']) {
    const response = await request('/api/v1/payments/stripe/checkout', subject, {
      method: 'POST',
      body: JSON.stringify({ orderId: orderOneId }),
    });
    assert.equal(response.status, 403, subject);
    assert.equal((await response.json()).error.code, 'FORBIDDEN', subject);
  }
  assert.equal(stripeProvider.createdRequests.length, 0);

  const limitedApp = createApp({
    authBaseUrl,
    findUserBySubject: async (subject) => users.get(subject) ?? null,
    paymentService,
    paymentRateLimiter: createRateLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      now: () => 1_000_000,
    }),
  });
  const limitedServer = await new Promise<Server>((resolve) => {
    const listeningServer = limitedApp.listen(0, () => resolve(listeningServer));
  });
  try {
    const limitedAddress = limitedServer.address();
    if (!limitedAddress || typeof limitedAddress === 'string') {
      throw new Error('Limited payment API test server did not bind to a TCP address.');
    }
    const limitedUrl = `http://127.0.0.1:${limitedAddress.port}`;
    const token = await createToken('identity-customer-one');
    const callCheckout = () => fetch(`${limitedUrl}/api/v1/payments/stripe/checkout`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ orderId: orderOneId }),
    });

    assert.equal((await callCheckout()).status, 200);
    assert.equal((await callCheckout()).status, 200);
    const blocked = await callCheckout();
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal((await blocked.json()).error.code, 'RATE_LIMITED');

    repository.seedOrder(makeOrder({
      id: orderTwoId,
      orderNumber: 'GB-2026-ORDERTWO000000000002',
      customerId: customerTwoId,
    }));
    const otherToken = await createToken('identity-customer-two');
    const otherCustomer = await fetch(`${limitedUrl}/api/v1/payments/stripe/checkout`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${otherToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ orderId: orderTwoId }),
    });
    assert.equal(otherCustomer.status, 200);
  } finally {
    await new Promise<void>((resolve, reject) => {
      limitedServer.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
});

test('checkout creates a Checkout Session only for the server-calculated order amount', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();

  const response = await request('/api/v1/payments/stripe/checkout', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId }),
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.data.orderId, orderOneId);
  assert.equal(body.data.orderNumber, 'GB-2026-ORDERONE000000000001');
  assert.equal(body.data.amount, 11000);
  assert.equal(body.data.currency, 'BDT');
  assert.equal(body.data.providerReference, 'cs_test_1');
  assert.equal(body.data.checkoutUrl, 'https://checkout.stripe.test/session/1');
  assert.equal(body.data.paymentStatus, undefined);

  assert.equal(stripeProvider.createdRequests.length, 1);
  const providerRequest = stripeProvider.createdRequests[0];
  assert.ok(providerRequest);
  assert.equal(providerRequest.amount, 11000);
  assert.equal(providerRequest.currency, 'BDT');
  assert.equal(providerRequest.customerEmail, customerOneEmail);
  assert.notEqual(providerRequest.customerEmail, 'token-supplied@example.invalid');
  assert.equal(
    providerRequest.successUrl,
    `${authBaseUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
  );
  assert.equal(
    providerRequest.cancelUrl,
    `${authBaseUrl}/checkout/cancel?orderId=${orderOneId}`,
  );

  const payment = await repository.findPaymentByOrderId(orderOneId);
  assert.ok(payment);
  assert.equal(payment.providerReference, 'cs_test_1');
  assert.equal(payment.amount, 11000);
  assert.equal(payment.paymentStatus, 'unpaid');
  assert.equal(payment.paidAt, null);

  const otherCustomer = await request('/api/v1/payments/stripe/checkout', 'identity-customer-two', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId }),
  });
  assert.equal(otherCustomer.status, 404);

  const injectedAmount = await request('/api/v1/payments/stripe/checkout', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId, amount: 1 }),
  });
  assert.equal(injectedAmount.status, 400);
  assert.equal((await injectedAmount.json()).error.code, 'VALIDATION_ERROR');

  const injectedEmail = await request('/api/v1/payments/stripe/checkout', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId, customerEmail: 'attacker@example.invalid' }),
  });
  assert.equal(injectedEmail.status, 400);
  assert.equal((await injectedEmail.json()).error.code, 'VALIDATION_ERROR');
  assert.equal(stripeProvider.createdRequests.length, 1);
});

test('checkout rejects paid, cancelled, and non-Stripe orders', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder(makeOrder({ paymentStatus: 'paid' }));
  const paidResponse = await request('/api/v1/payments/stripe/checkout', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId }),
  });
  assert.equal(paidResponse.status, 409);
  assert.equal((await paidResponse.json()).error.code, 'ORDER_ALREADY_PAID');

  repository.seedOrder(makeOrder({ status: 'cancelled' }));
  const cancelledResponse = await request('/api/v1/payments/stripe/checkout', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId }),
  });
  assert.equal(cancelledResponse.status, 422);
  assert.equal((await cancelledResponse.json()).error.code, 'INVALID_ORDER_STATUS');

  repository.seedOrder(makeOrder({ paymentMethod: 'cash_on_delivery' }));
  const codResponse = await request('/api/v1/payments/stripe/checkout', 'identity-customer-one', {
    method: 'POST',
    body: JSON.stringify({ orderId: orderOneId }),
  });
  assert.equal(codResponse.status, 422);
  assert.equal((await codResponse.json()).error.code, 'INVALID_ORDER_STATUS');
  assert.equal(stripeProvider.createdRequests.length, 0);
});

test('repeated checkout expires the previous session and does not replace a completed payment', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  const first = await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);
  assert.equal(first.providerReference, 'cs_test_1');

  stripeProvider.expireResult = { status: 'complete', paymentStatus: 'paid' };
  await assert.rejects(
    paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail),
    PaymentOrderAlreadyPaidError,
  );
  assert.deepEqual(stripeProvider.expireCalls, ['cs_test_1']);
  assert.equal(stripeProvider.createdRequests.length, 1);

  stripeProvider.expireResult = { status: 'expired', paymentStatus: 'unpaid' };
  const second = await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);
  assert.equal(second.providerReference, 'cs_test_2');
  assert.deepEqual(stripeProvider.expireCalls, ['cs_test_1', 'cs_test_1']);
  const payment = await repository.findPaymentByOrderId(orderOneId);
  assert.equal(payment?.providerReference, 'cs_test_2');
});

test('webhook rejects invalid signatures without changing payment or order state', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);
  const payload = JSON.stringify(completedEvent('evt_invalid_sig', 'cs_test_1'));
  const wrongSecretSignature = signPayload(payload, 'whsec_attacker_secret');
  const validSignature = signPayload(payload);

  const wrongSignatureResponse = await postWebhook(payload, wrongSecretSignature);
  assert.equal(wrongSignatureResponse.status, 400);
  assert.equal(
    (await wrongSignatureResponse.json()).error.code,
    'PAYMENT_SIGNATURE_INVALID',
  );

  const missingSignatureResponse = await postWebhook(payload);
  assert.equal(missingSignatureResponse.status, 400);
  assert.equal(
    (await missingSignatureResponse.json()).error.code,
    'PAYMENT_SIGNATURE_INVALID',
  );

  const tamperedPayload = JSON.stringify(completedEvent('evt_tampered', 'cs_test_1'));
  const tamperedResponse = await postWebhook(tamperedPayload, validSignature);
  assert.equal(tamperedResponse.status, 400);
  assert.equal(
    (await tamperedResponse.json()).error.code,
    'PAYMENT_SIGNATURE_INVALID',
  );

  assert.equal(repository.events.size, 0);
  assert.equal(repository.restoreCalls, 0);
  assert.equal(repository.markPaidCalls, 0);
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'unpaid');
  assert.equal((await repository.findPaymentByOrderId(orderOneId))?.paymentStatus, 'unpaid');
});

test('verified completed event marks order paid and duplicate event is idempotent', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  const payload = JSON.stringify(completedEvent('evt_completed_1', 'cs_test_1'));
  const first = await postWebhook(payload, signPayload(payload));
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {
    success: true,
    data: { received: true, duplicate: false },
  });
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'paid');
  const paidPayment = await repository.findPaymentByOrderId(orderOneId);
  assert.equal(paidPayment?.paymentStatus, 'paid');
  assert.equal(paidPayment?.paidAt?.toISOString(), '2026-12-23T00:00:00.000Z');
  assert.equal(repository.markPaidCalls, 1);
  assert.equal(repository.restoreCalls, 0);

  const duplicate = await postWebhook(payload, signPayload(payload));
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), {
    success: true,
    data: { received: true, duplicate: true },
  });
  assert.equal(repository.markPaidCalls, 1);
  assert.equal(
    (await repository.findPaymentByOrderId(orderOneId))?.paidAt?.toISOString(),
    '2026-12-23T00:00:00.000Z',
  );

  const replayWithNewEventId = JSON.stringify(completedEvent('evt_completed_2', 'cs_test_1'));
  const replay = await postWebhook(replayWithNewEventId, signPayload(replayWithNewEventId));
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).data.duplicate, false);
  assert.equal(repository.markPaidCalls, 1);
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'paid');
});

test('completed event ignores mismatched amount, currency, or order metadata', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  const mismatchedAmount = completedEvent('evt_mismatch_amount', 'cs_test_1');
  mismatchedAmount.data.object.amount_total = 10999;
  const amountResponse = await postWebhook(
    JSON.stringify(mismatchedAmount),
    signPayload(JSON.stringify(mismatchedAmount)),
  );
  assert.equal(amountResponse.status, 200);
  assert.equal((await amountResponse.json()).data.duplicate, false);

  const mismatchedCurrency = completedEvent('evt_mismatch_currency', 'cs_test_1');
  mismatchedCurrency.data.object.currency = 'usd';
  const currencyResponse = await postWebhook(
    JSON.stringify(mismatchedCurrency),
    signPayload(JSON.stringify(mismatchedCurrency)),
  );
  assert.equal(currencyResponse.status, 200);

  const mismatchedOrder = completedEvent('evt_mismatch_order', 'cs_test_1');
  mismatchedOrder.data.object.metadata.orderId = '777777777777777777777777';
  const orderResponse = await postWebhook(
    JSON.stringify(mismatchedOrder),
    signPayload(JSON.stringify(mismatchedOrder)),
  );
  assert.equal(orderResponse.status, 200);

  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'unpaid');
  assert.equal((await repository.findPaymentByOrderId(orderOneId))?.paymentStatus, 'unpaid');
  assert.equal(repository.markPaidCalls, 0);

  const validPayload = JSON.stringify(completedEvent('evt_mismatch_valid', 'cs_test_1'));
  const validResponse = await postWebhook(validPayload, signPayload(validPayload));
  assert.equal(validResponse.status, 200);
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'paid');
  assert.equal(repository.markPaidCalls, 1);
});

test('verified expired event cancels the unpaid order and restores stock exactly once', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  const payload = JSON.stringify(expiredEvent('evt_expired_1', 'cs_test_1'));
  const first = await postWebhook(payload, signPayload(payload));
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), {
    success: true,
    data: { received: true, duplicate: false },
  });
  assert.equal(repository.orders.get(orderOneId)?.status, 'cancelled');
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'unpaid');
  assert.equal(repository.products.get(productOneId), 10);
  assert.equal(repository.products.get(productTwoId), 20);
  assert.equal(repository.restoreCalls, 1);

  const duplicate = await postWebhook(payload, signPayload(payload));
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), {
    success: true,
    data: { received: true, duplicate: true },
  });
  assert.equal(repository.products.get(productOneId), 10);
  assert.equal(repository.restoreCalls, 1);

  const replayWithNewEventId = JSON.stringify(expiredEvent('evt_expired_2', 'cs_test_1'));
  const replay = await postWebhook(replayWithNewEventId, signPayload(replayWithNewEventId));
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).data.duplicate, false);
  assert.equal(repository.orders.get(orderOneId)?.status, 'cancelled');
  assert.equal(repository.products.get(productOneId), 10);
  assert.equal(repository.restoreCalls, 1);
});

test('expired event does not cancel paid orders and unpaid completed sessions do not mark paid', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  const unpaidCompletedPayload = JSON.stringify({
    id: 'evt_unpaid_complete',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        status: 'complete',
        payment_status: 'unpaid',
        amount_total: 11000,
        currency: 'bdt',
        metadata: { orderId: orderOneId },
      },
    },
  });
  const unpaidCompleted = await postWebhook(unpaidCompletedPayload, signPayload(unpaidCompletedPayload));
  assert.equal(unpaidCompleted.status, 200);
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'unpaid');
  assert.equal(repository.markPaidCalls, 0);

  const storedOrder = repository.orders.get(orderOneId);
  assert.ok(storedOrder);
  storedOrder.paymentStatus = 'paid';
  const expiredPayload = JSON.stringify(expiredEvent('evt_expired_paid', 'cs_test_1'));
  const expiredResponse = await postWebhook(expiredPayload, signPayload(expiredPayload));
  assert.equal(expiredResponse.status, 200);
  assert.equal(repository.orders.get(orderOneId)?.status, 'pending');
  assert.equal(repository.restoreCalls, 0);
});

test('webhook retry is processed after a processing failure instead of being skipped as a duplicate', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  const payload = JSON.stringify(expiredEvent('evt_retry_failure', 'cs_test_1'));
  repository.failNextTransaction = true;
  repository.failEventCleanup = true;
  const failed = await postWebhook(payload, signPayload(payload));
  assert.equal(failed.status, 500);
  assert.equal((await failed.json()).error.code, 'INTERNAL_ERROR');
  assert.equal(repository.events.has('evt_retry_failure'), false);
  assert.equal(repository.orders.get(orderOneId)?.status, 'pending');
  assert.equal(repository.restoreCalls, 0);

  repository.failEventCleanup = false;
  const retry = await postWebhook(payload, signPayload(payload));
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), {
    success: true,
    data: { received: true, duplicate: false },
  });
  assert.equal(repository.events.has('evt_retry_failure'), true);
  assert.equal(repository.orders.get(orderOneId)?.status, 'cancelled');
  assert.equal(repository.products.get(productOneId), 10);
  assert.equal(repository.products.get(productTwoId), 20);
  assert.equal(repository.restoreCalls, 1);

  const duplicate = await postWebhook(payload, signPayload(payload));
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).data.duplicate, true);
  assert.equal(repository.restoreCalls, 1);
});

test('expired event for a replaced Checkout Session does not cancel the order or restore stock', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  const first = await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);
  assert.equal(first.providerReference, 'cs_test_1');

  stripeProvider.expireResult = { status: 'expired', paymentStatus: 'unpaid' };
  const second = await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);
  assert.equal(second.providerReference, 'cs_test_2');
  assert.deepEqual(stripeProvider.expireCalls, ['cs_test_1']);

  const oldExpiredPayload = JSON.stringify(expiredEvent('evt_old_expired', 'cs_test_1'));
  const oldExpired = await postWebhook(oldExpiredPayload, signPayload(oldExpiredPayload));
  assert.equal(oldExpired.status, 200);
  assert.deepEqual(await oldExpired.json(), {
    success: true,
    data: { received: true, duplicate: false },
  });
  assert.equal(repository.orders.get(orderOneId)?.status, 'pending');
  assert.equal(repository.orders.get(orderOneId)?.paymentStatus, 'unpaid');
  assert.equal(repository.products.get(productOneId), 8);
  assert.equal(repository.products.get(productTwoId), 19);
  assert.equal(repository.restoreCalls, 0);

  const currentExpiredPayload = JSON.stringify(expiredEvent('evt_current_expired', 'cs_test_2'));
  const currentExpired = await postWebhook(currentExpiredPayload, signPayload(currentExpiredPayload));
  assert.equal(currentExpired.status, 200);
  assert.equal(repository.orders.get(orderOneId)?.status, 'cancelled');
  assert.equal(repository.products.get(productOneId), 10);
  assert.equal(repository.products.get(productTwoId), 20);
  assert.equal(repository.restoreCalls, 1);
});

test('checkout requests a Checkout Session expiry about 31 minutes after creation', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  const expectedExpiresAt =
    Math.floor(new Date('2026-12-23T00:00:00.000Z').getTime() / 1000) +
    CHECKOUT_SESSION_TTL_SECONDS;
  assert.equal(CHECKOUT_SESSION_TTL_SECONDS, 31 * 60);
  const providerRequest = stripeProvider.createdRequests[0];
  assert.ok(providerRequest);
  assert.equal(providerRequest.expiresAt, expectedExpiresAt);

  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(
      JSON.stringify({ id: 'cs_test_client', url: 'https://checkout.stripe.test/client' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  const client = createStripeClient({
    secretKey: 'sk_test_example',
    fetchImpl: fakeFetch,
  });
  const created = await client.createCheckoutSession(providerRequest);
  assert.equal(created.id, 'cs_test_client');
  assert.equal(capturedUrl, 'https://api.stripe.com/v1/checkout/sessions');
  const body = new URLSearchParams(String(capturedInit?.body));
  assert.equal(body.get('expires_at'), String(expectedExpiresAt));
  assert.equal(body.get('customer_email'), customerOneEmail);
  assert.equal(body.get('line_items[0][price_data][unit_amount]'), '11000');
});

test('expireOrderSession confirms expiration, withholds paid sessions, and retries unconfirmed ones', async () => {
  repository.reset();
  stripeProvider.reset();
  repository.seedOrder();
  await paymentService.createCheckout(customerOneId, orderOneId, customerOneEmail);

  stripeProvider.expireResult = { status: 'expired', paymentStatus: 'unpaid' };
  assert.equal(await paymentService.expireOrderSession(orderOneId), 'expired');
  assert.deepEqual(stripeProvider.expireCalls, ['cs_test_1']);

  stripeProvider.expireResult = { status: 'complete', paymentStatus: 'paid' };
  assert.equal(await paymentService.expireOrderSession(orderOneId), 'paid');

  stripeProvider.expireResult = new Error('provider unavailable');
  await assert.rejects(
    paymentService.expireOrderSession(orderOneId),
    StripeSessionUnavailableError,
  );

  const payment = await repository.findPaymentByOrderId(orderOneId);
  assert.ok(payment);
  const storedPayment = repository.payments.get(payment.id);
  assert.ok(storedPayment);
  storedPayment.paymentStatus = 'paid';
  stripeProvider.expireCalls = [];
  assert.equal(await paymentService.expireOrderSession(orderOneId), 'paid');
  assert.deepEqual(stripeProvider.expireCalls, []);

  assert.equal(await paymentService.expireOrderSession('999999999999999999999999'), 'expired');
});
