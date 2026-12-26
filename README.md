# GreenBasket Server

Express + TypeScript + Mongoose API for the GreenBasket grocery marketplace.

The backend owns authentication verification, role and store authorization, catalogue and product management, server-side cart and order pricing, inventory reservation, Stripe Checkout and webhook processing, dashboard analytics, ImgBB image upload proxying, and the Gemini grocery assistant.

## Live API
https://greenbasket-b14-a10-server.vercel.app/

## Repositories
- Client: https://github.com/SajidSarman/GreenBasket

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

### Local or long-running host

```bash
npm run build
npm start
```

The compiled entrypoint is `dist/server.js`. At startup the server validates configuration, connects to MongoDB, then listens on `PORT`; it closes the HTTP server and disconnects the database on `SIGINT`/`SIGTERM`.

### Vercel

This repository follows Vercel's zero-configuration Express deployment model (`https://vercel.com/docs/frameworks/backend/express`):

- `package.json` uses `"type": "module"` and includes `express` in `dependencies`.
- `src/app.ts` imports Express and has a default export, so Vercel detects it as the Express entrypoint. No `vercel.json`, `/api` folder, rewrites, or custom build/output settings are required. The regular `npm run build` step still produces `dist/`, including `dist/app.js` with the same default export.
- The default export lazily creates the configured production app once per function instance and registers a database-readiness middleware before routes. Every request (including `/health` and the Stripe webhook) awaits `connectDatabase(config.mongoUri)` before being handled.
- `src/config/db.ts` reuses an active Mongoose connection and shares an in-flight connection attempt across concurrent cold-start requests, which works with Vercel Fluid compute instances.
- `src/server.ts` remains the local/long-running entrypoint. It still calls `app.listen` and handles graceful shutdown; Vercel uses the `src/app.ts` default export instead.
- The Stripe webhook route keeps `express.raw(...)` registered before the global JSON parser. Vercel forwards the raw request stream, so signature verification still receives the exact raw body bytes.
- Add all required environment variables from the table above in the Vercel project settings for Production and Preview (and Development if you use `vercel dev`). Use `NODE_ENV=production`, an HTTPS `BETTER_AUTH_URL`, and test-mode Stripe keys. `PORT` is only used by the local/long-running server and is ignored by Vercel.
- Deploy by importing the repository in Vercel or running `vercel deploy` / `vercel deploy --prod`. After deploying, verify `GET https://<your-deployment>/health` and configure the Stripe webhook endpoint as `https://<your-deployment>/api/v1/webhooks/stripe`.

Notes for serverless hosts:

- Rate limits are stored in memory per function instance, so limits are not shared across separate Vercel instances. Use a shared store if you need a global limit.
- The health response reports `database: "connected"` after the startup/readiness connection; it does not run a separate MongoDB ping for each request.
- MongoDB must be a replica set (Atlas) because orders, cancellations, and webhook state changes use transactions.
