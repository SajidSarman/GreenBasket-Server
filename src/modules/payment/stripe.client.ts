import { createHmac, timingSafeEqual } from 'node:crypto';

export type StripeSessionPaymentStatus = 'paid' | 'unpaid' | 'no_payment_required';

export interface StripeCheckoutSessionRequest {
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerEmail: string;
  amount: number;
  currency: string;
  expiresAt: number;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeCheckoutSessionCreated {
  id: string;
  url: string;
}

export interface StripeSessionExpirationResult {
  status: 'expired' | 'complete';
  paymentStatus: StripeSessionPaymentStatus;
}

export interface StripeProvider {
  createCheckoutSession(input: StripeCheckoutSessionRequest): Promise<StripeCheckoutSessionCreated>;
  expireCheckoutSession(sessionId: string): Promise<StripeSessionExpirationResult>;
}

export interface StripeClientOptions {
  secretKey: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class StripeProviderError extends Error {
  constructor(message = 'Stripe is temporarily unavailable.') {
    super(message);
    this.name = 'StripeProviderError';
  }
}

export class StripeSignatureError extends Error {
  constructor(message = 'The Stripe webhook signature is invalid.') {
    super(message);
    this.name = 'StripeSignatureError';
  }
}

export class StripeEventPayloadError extends Error {
  constructor(message = 'The Stripe webhook payload is invalid.') {
    super(message);
    this.name = 'StripeEventPayloadError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function stripeRequest(
  fetchImpl: typeof fetch,
  secretKey: string,
  apiBaseUrl: string,
  method: 'GET' | 'POST',
  path: string,
  form?: URLSearchParams,
): Promise<unknown> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${secretKey}`,
  };
  const init: RequestInit = { method, headers };
  if (form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    init.body = form.toString();
  }

  let response: Response;
  try {
    response = await fetchImpl(`${apiBaseUrl}${path}`, init);
  } catch {
    throw new StripeProviderError();
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    throw new StripeProviderError();
  }
  return payload;
}

function readSessionStatus(session: unknown): 'open' | 'complete' | 'expired' | null {
  if (!isRecord(session)) return null;
  return session.status === 'open' || session.status === 'complete' || session.status === 'expired'
    ? session.status
    : null;
}

function readPaymentStatus(session: unknown): StripeSessionPaymentStatus {
  if (!isRecord(session)) return 'unpaid';
  return session.payment_status === 'paid' ||
    session.payment_status === 'no_payment_required'
    ? session.payment_status
    : 'unpaid';
}

function retrieveCheckoutSession(
  fetchImpl: typeof fetch,
  secretKey: string,
  apiBaseUrl: string,
  sessionId: string,
): Promise<unknown> {
  return stripeRequest(
    fetchImpl,
    secretKey,
    apiBaseUrl,
    'GET',
    `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export function createStripeClient(options: StripeClientOptions): StripeProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? 'https://api.stripe.com').replace(/\/+$/, '');

  return {
    async createCheckoutSession(input) {
      const form = new URLSearchParams();
      form.set('mode', 'payment');
      form.set('success_url', input.successUrl);
      form.set('cancel_url', input.cancelUrl);
      form.set('expires_at', String(input.expiresAt));
      form.set('client_reference_id', input.orderId);
      form.set('customer_email', input.customerEmail);
      form.set('metadata[orderId]', input.orderId);
      form.set('metadata[orderNumber]', input.orderNumber);
      form.set('metadata[customerId]', input.customerId);
      form.set('line_items[0][price_data][currency]', input.currency.toLowerCase());
      form.set('line_items[0][price_data][unit_amount]', String(input.amount));
      form.set(
        'line_items[0][price_data][product_data][name]',
        `GreenBasket order ${input.orderNumber}`,
      );
      form.set('line_items[0][quantity]', '1');

      const session = await stripeRequest(
        fetchImpl,
        options.secretKey,
        apiBaseUrl,
        'POST',
        '/v1/checkout/sessions',
        form,
      );
      if (!isRecord(session) || typeof session.id !== 'string' || typeof session.url !== 'string') {
        throw new StripeProviderError();
      }
      return { id: session.id, url: session.url };
    },

    async expireCheckoutSession(sessionId) {
      const current = await retrieveCheckoutSession(
        fetchImpl,
        options.secretKey,
        apiBaseUrl,
        sessionId,
      );
      const status = readSessionStatus(current);
      if (!status) throw new StripeProviderError();
      if (status === 'complete') {
        return { status: 'complete', paymentStatus: readPaymentStatus(current) };
      }
      if (status === 'expired') {
        return { status: 'expired', paymentStatus: readPaymentStatus(current) };
      }

      let expiredSession: unknown;
      try {
        expiredSession = await stripeRequest(
          fetchImpl,
          options.secretKey,
          apiBaseUrl,
          'POST',
          `/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
        );
      } catch (error) {
        if (error instanceof StripeProviderError) {
          const latest = await retrieveCheckoutSession(
            fetchImpl,
            options.secretKey,
            apiBaseUrl,
            sessionId,
          ).catch(() => null);
          const latestStatus = readSessionStatus(latest);
          if (latestStatus === 'complete') {
            return { status: 'complete', paymentStatus: readPaymentStatus(latest) };
          }
          if (latestStatus === 'expired') {
            return { status: 'expired', paymentStatus: readPaymentStatus(latest) };
          }
        }
        throw error;
      }

      if (readSessionStatus(expiredSession) !== 'expired') {
        throw new StripeProviderError('Stripe Checkout Session expiration was not confirmed.');
      }
      return { status: 'expired', paymentStatus: readPaymentStatus(expiredSession) };
    },
  };
}

function parseSignatureHeader(signatureHeader: string): {
  timestamp: number;
  signatures: string[];
} {
  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(',')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') {
      if (!/^\d+$/.test(value)) throw new StripeSignatureError();
      timestamp = Number(value);
    } else if (key === 'v1') {
      signatures.push(value);
    }
  }
  if (timestamp === undefined || !Number.isSafeInteger(timestamp) || signatures.length === 0) {
    throw new StripeSignatureError();
  }
  return { timestamp, signatures };
}

export function constructStripeEvent(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  options: { toleranceSeconds?: number; nowSeconds?: number } = {},
): unknown {
  if (!signatureHeader) throw new StripeSignatureError();
  const payload = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const { timestamp, signatures } = parseSignatureHeader(signatureHeader);
  const toleranceSeconds = options.toleranceSeconds ?? 300;
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    throw new StripeSignatureError();
  }

  const expected = createHmac('sha256', webhookSecret)
    .update(Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), payload]))
    .digest();
  const matches = signatures.some((signature) => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const candidate = Buffer.from(signature, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
  if (!matches) throw new StripeSignatureError();

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString('utf8'));
  } catch {
    throw new StripeEventPayloadError();
  }
  if (!isRecord(parsed)) throw new StripeEventPayloadError();
  return parsed;
}
