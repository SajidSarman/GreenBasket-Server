# GreenBasket Stripe Payments

## Why Checkout Session (not PaymentIntent)

GreenBasket uses **Stripe Checkout Sessions** (`mode: 'payment'`), as required by
`docs/API-CONTRACT.md`:

- Checkout hosts the card form, 3-D Secure / authentication, and payment-method UI,
  keeping PCI-sensitive card data out of GreenBasket's frontend and backend.
- The session binds the payable amount to server-side `price_data` created from the
  order's server-calculated total; no client-supplied amount, currency, status, or
  email is accepted.
- The session ID is the persisted `providerReference`, and Stripe's signed webhook
  events (`checkout.session.completed`, `checkout.session.expired`) are authoritative
  for payment state.
- An open session can be expired through the Stripe API before cancelling an unpaid
  Stripe order, so reserved stock is only released after the provider confirms the
  session can no longer be paid.
- Success/cancel redirects are UX only; `GET` redirects never mark an order paid.

## Server configuration names

Add these to the local `.env` (never committed) and keep placeholders in
`.env.example`:

| Variable | Purpose |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe **test mode** secret key (`sk_test_...`). Live keys are rejected at startup. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the Stripe webhook endpoint (`whsec_...`). |

`BETTER_AUTH_URL` (already required) is the frontend origin used to build the
Stripe Checkout return URLs:

- Success: `{BETTER_AUTH_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`
- Cancel: `{BETTER_AUTH_URL}/checkout/cancel?orderId={ORDER_ID}`

## Flow

1. Customer creates an order with `paymentMethod: "stripe"`. Stock is reserved and
   the order stays `unpaid`.
2. `POST /api/v1/payments/stripe/checkout` with `{ "orderId": "<24-hex-id>" }`:
   - verifies the authenticated customer owns the order;
   - recalculates the payable amount from order items plus the fixed delivery fee
     and verifies it matches the stored server totals;
   - expires any previous unpaid Checkout Session for the order;
   - creates a Checkout Session for that server-calculated amount in `bdt`
     (minor units / poisha), sets `customer_email` from the authenticated backend
     user record (never from the request body or JWT email claims),
     sets `expires_at` to 31 minutes after creation, and upserts the `Payment`
     record with the session ID.
3. `POST /api/v1/webhooks/stripe` verifies `Stripe-Signature` against the raw request
   body and a 5-minute timestamp tolerance, then:
   - claims the event ID in `stripewebhookevents`; duplicate event IDs return `200`
     with `duplicate: true` and no side effects;
   - `checkout.session.completed` with `payment_status: "paid"` and matching
     amount/currency marks the Payment and Order `paid` (never a cancelled order);
   - `checkout.session.expired` atomically cancels the associated unpaid Stripe
     order and restores stock exactly once (guarded by order status/payment status).
4. Customer/manager cancellation of an unpaid Stripe order calls Stripe to
   expire or confirm expiration of the session **before** the MongoDB transaction.
   - Completed/paid session: `409 ORDER_ALREADY_PAID`, no stock restored.
   - Expiration failure/unconfirmed: `503 PAYMENT_SESSION_EXPIRATION_FAILED`, order
     and stock unchanged.
   - Expired/absent session: order is cancelled and stock restored in one transaction.
   - Paid orders can never be cancelled (`409 ORDER_ALREADY_PAID`).

## Local webhook testing

Requires MongoDB replica set (transactions) and the Stripe CLI installed.

1. Put test-mode values in `.env`:
   `STRIPE_SECRET_KEY=sk_test_...` and, after step 2, the `whsec_...` value shown by
   the CLI.
2. Forward Stripe events to the local API:
   ```bash
   stripe listen --forward-to localhost:5000/api/v1/webhooks/stripe
   ```
3. Copy the printed webhook signing secret into `STRIPE_WEBHOOK_SECRET` and restart
   the server (`npm run dev`).
4. Create a `stripe` order through the frontend/API, create a checkout session with
   `POST /api/v1/payments/stripe/checkout`, pay with a Stripe test card on the
   returned Checkout URL, or trigger events directly:
   ```bash
   stripe trigger checkout.session.completed
   stripe trigger checkout.session.expired
   ```
5. Confirm the order/payment state changes only after the signed webhook arrives.
   Sending the same event twice should return `duplicate: true` without repeating
   stock restoration or state changes.
