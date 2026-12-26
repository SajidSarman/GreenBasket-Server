# GreenBasket Server

Express + TypeScript + Mongoose API for the GreenBasket grocery marketplace.

The backend owns authentication verification, role and store authorization, catalogue and product management, server-side cart and order pricing, inventory reservation, Stripe Checkout and webhook processing, dashboard analytics, ImgBB image upload proxying, and the Gemini grocery assistant.

## Requirements

- Node.js 20 or newer (tested with the repository's installed Node.js toolchain)
- MongoDB Atlas (or another MongoDB replica set) for application transactions
- Better Auth JWT/JWKS endpoint configured for the frontend origin
- Stripe test-mode account and webhook secret
- ImgBB API key
- Gemini API key

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create a local environment file from the placeholder template:

   ```powershell
   Copy-Item .env.example .env
   ```

   Fill in the variables below using local test-mode values. Never commit `.env`; it is ignored by Git.

3. Optionally seed the demo categories, store, manager, and products:

   ```bash
   npm run seed
   ```

4. Start the development server:

   ```bash
   npm run dev
   ```

The API listens on `http://localhost:5000` by default (`PORT` overrides it).

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start `src/server.ts` with `tsx watch` |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled server from `dist/server.js` |
| `npm run seed` | Seed demo catalogue data |
| `npm run typecheck` | Run TypeScript without emitting files |
| `npm test` | Run the API test suite with the Node.js test runner through `tsx` |

The tests use in-memory repositories and fake identity/provider clients. They do not require a live MongoDB instance, Stripe, ImgBB, or Gemini credentials.

## Environment variables

Use placeholders only in documentation and `.env.example`; never commit real secrets.

| Variable | Required | Default / example placeholder | Notes |
|---|---|---|---|
| `MONGODB_URI` | Yes | `mongodb+srv://<username>:<password>@<cluster-host>/<database>?retryWrites=true&w=majority` | Use a replica-set deployment because orders, cancellations, and webhook state changes use transactions. |
| `BETTER_AUTH_URL` | Yes | `https://<your-frontend-domain>` | Exact frontend origin with scheme and host, no path. Used as the Better Auth issuer/audience and JWKS base, Stripe return URL base, and the CORS origin allowlist. Production must use HTTPS. |
| `PORT` | No | `5000` | Integer from `1` to `65535`. |
| `NODE_ENV` | No | `development` | One of `development`, `test`, or `production`. |
| `STRIPE_SECRET_KEY` | Yes | `sk_test_<placeholder>` | Stripe test-mode secret key. Live keys and other prefixes are rejected at startup. |
| `STRIPE_WEBHOOK_SECRET` | Yes | `whsec_<placeholder>` | Stripe webhook signing secret for `POST /api/v1/webhooks/stripe`. |
| `IMGBB_API_KEY` | Yes | `<imgbb-api-key-placeholder>` | Server-side ImgBB key; never returned to clients. |
| `GEMINI_API_KEY` | Yes | `<gemini-api-key-placeholder>` | Server-side Gemini key; never returned to clients. |
| `GEMINI_MODEL` | No | `gemini-helium` | Gemini model identifier used by the assistant. |

See `docs/PAYMENTS.md` for local Stripe CLI webhook testing.

## Packages used

Runtime dependencies:

- `express` — HTTP server and routing
- `mongoose` — MongoDB ODM, schema validation, transactions, and aggregations
- `cors` — explicit frontend-origin CORS handling
- `dotenv` — loads local environment variables for the server and seed scripts
- `jose` — verifies Better Auth EdDSA JWTs against remote JWKS

Development dependencies:

- `typescript` — strict TypeScript compilation
- `tsx` — TypeScript execution, watch mode, seed script, and tests
- `@types/node`, `@types/express`, `@types/cors` — TypeScript declarations

No additional packages are required.

## API and security notes

- Full endpoint contract: `docs/API-CONTRACT.md`.
- Health check: `GET /health` returns `{ "success": true, "data": { "status": "ok", "database": "connected" } }`.
- CORS allows only the configured frontend origin (`BETTER_AUTH_URL`, or an explicit `corsOrigins` override when calling `createApp`). Wildcard CORS is not used.
- Request limits:
  - JSON bodies: `100 KB`
  - Stripe webhook raw body: `1 MB`
  - Image upload multipart body: `4 MB` image limit plus `64 KB` multipart overhead
- The Stripe webhook uses `express.raw` before JSON parsing so signature verification runs against the exact raw bytes. Event IDs are persisted for idempotent processing.
- Rate limits are in memory per server process and return `429 RATE_LIMITED` with `Retry-After`:
  - Stripe checkout: 10 requests per 60 seconds per authenticated customer
  - Image upload: 20 requests per 60 seconds per authenticated user
  - Assistant: 10 requests per 60 seconds per authenticated customer

## Build and deployment

```bash
npm run build
npm start
```

The compiled entrypoint is `dist/server.js`. At startup the server validates configuration, connects to MongoDB, then listens on `PORT`; it closes the HTTP server and disconnects the database on `SIGINT`/`SIGTERM`.

Vercel/serverless notes:

- `createApp` in `src/app.ts` is exported separately from `src/server.ts` for reuse by adapters and tests.
- `src/config/db.ts` reuses an already-connected Mongoose connection and shares an in-flight connection attempt across concurrent calls during cold starts.
- The Stripe webhook raw-body route is registered before the global JSON parser.
- This repository does not include a platform-specific `api/` function or `vercel.json`, because no Vercel project/runtime adapter is configured. To deploy on Vercel, add a Node serverless entrypoint that calls `connectDatabase`, creates the app once per instance, and invokes it with the platform request/response; otherwise run `npm start` on a long-running host.
