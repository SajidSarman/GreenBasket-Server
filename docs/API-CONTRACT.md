# GreenBasket API Contract

## 1. Purpose and scope

This document is the source of truth for communication between the GreenBasket frontend and backend. It defines the planned Part 01 architecture and API surface only. It does not implement routes or application behavior.

The backend is responsible for authentication validation, authorization, data validation, prices, discounts, stock, order totals, payment state, and inventory. The frontend is responsible for presentation, navigation, form UX, client state, and displaying API results.

## 2. Current repository audit

### Existing technologies

- Runtime: Node.js
- Language: TypeScript with strict compiler settings
- HTTP framework: Express 5
- CORS middleware: `cors`
- Configuration package: `dotenv`
- Development runner: `tsx`
- Database package currently installed: native MongoDB driver
- Build output: `dist/server.js`

### Existing implementation

The repository currently has a minimal root-level `server.ts` entrypoint. It creates an Express application, enables JSON parsing and CORS, serves `TEST` at `/`, and listens on `PORT` or port `5000`.

The current structure has no modular domain directories, authentication middleware, Mongoose models, centralized error handling, or API contract implementation. It also retains a native MongoDB dependency, even though feature development must use Mongoose as the only application database abstraction.

## 3. Target backend architecture

### Runtime structure

- `src/app.ts`: Express middleware, API routes, 404 handling, and centralized error handling.
- `src/server.ts`: database connection and HTTP server startup.
- `src/config/db.ts`: Mongoose connection setup.
- `src/config/env.ts`: server configuration parsing and validation.
- `src/middleware/`: authentication, role checks, request validation, 404 handling, and error handling.
- `src/modules/<feature>/`: feature modules following `model.ts`, `controller.ts`, and `route.ts`; add `service.ts` only when business rules require separation.
- `src/utils/`: narrowly scoped reusable utilities.
- `src/types/`: shared backend types.

Mongoose is the only feature-data database abstraction. The native MongoDB package must not be used for application queries. The legacy root `server.ts` entrypoint will be migrated out of the process entry role in favor of `src/server.ts` and `src/app.ts`.

### Target modules

| Module | Responsibility |
|---|---|
| Auth/User | Map verified Better Auth subjects to backend users and enforce status/role |
| Store | Store records and manager assignments |
| Category | Public catalogue categories |
| Product | Catalogue, pricing, stock, and manager CRUD |
| Cart | Customer cart references and quantities |
| Order | Server-calculated orders and status transitions |
| Payment | Stripe sessions, persisted payment state, and idempotency |
| Upload | Server-side ImgBB image upload proxy |
| Assistant | Server-side, catalogue-grounded Gemini assistant |
| Analytics | Aggregated admin and manager dashboard data |

## 4. Frontend-backend communication

Base URL:

```text
/api/v1
```

The frontend sends a short-lived Better Auth JWT bearer token for protected requests. The planned integration uses the [documented Better Auth JWT plugin](https://www.better-auth.com/docs/plugins/jwt) (`jwt()` server plugin and `jwtClient()` client plugin); the frontend obtains the token through `authClient.token()`:

```http
Authorization: Bearer <token>
Content-Type: application/json
```

The authentication service uses the same `BETTER_AUTH_URL` environment variable in the frontend and backend. With Better Auth's default auth path, the JWKS endpoint is `{BETTER_AUTH_URL}/api/auth/jwks`. The expected issuer and audience are both the exact base URL; tokens must have valid `iat`, `exp`, and `sub` claims, use `EdDSA` (Ed25519), and have a maximum lifetime of 15 minutes. These are the documented JWT plugin defaults; if the frontend changes the issuer, audience, signing algorithm, expiration, or JWKS path, update this contract and backend configuration together before deployment.

The backend verifies the signature against the remote JWKS and enforces the issuer, audience, expiry, subject, and algorithm. It maps only the verified `sub` to `User.authSubject`. It ignores role and user ID claims; the backend user record is authoritative for role, status, and manager/store authorization.

All successful and error bodies use JSON:

```json
{
  "success": true,
  "data": {},
  "meta": {}
}
```

```json
{
  "success": false,
  "error": {
    "code": "STABLE_ERROR_CODE",
    "message": "Human-readable safe message",
    "details": {}
  }
}
```

`meta` is optional and is primarily used for pagination. `details` is optional and may contain field validation errors or safe resource context. Internal exceptions and stack traces must not be returned to clients.

### Common HTTP status codes

| Status | Meaning |
|---|---|
| `200` | Successful read or update |
| `201` | Resource created |
| `400` | Invalid or malformed input |
| `401` | Missing or invalid authentication |
| `403` | Authenticated but not authorized |
| `404` | Resource not found or not visible |
| `409` | State or resource conflict |
| `422` | Input is valid but violates a domain rule |
| `429` | Too many requests |
| `500` | Unexpected server failure |

### Stable error codes

| Code | Typical status |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `UNAUTHENTICATED` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `EMAIL_ALREADY_EXISTS` | 409 |
| `CROSS_STORE_CART` | 422 |
| `INSUFFICIENT_STOCK` | 422 |
| `INVALID_ORDER_STATUS` | 422 |
| `MANAGER_PENDING` | 403 |
| `ACCOUNT_PENDING` | 403 |
| `USER_DISABLED` | 403 |
| `USER_NOT_REGISTERED` | 403 |
| `AUTH_PROVIDER_UNAVAILABLE` | 503 |
| `PAYMENT_SIGNATURE_INVALID` | 400 |
| `RATE_LIMITED` | 429 |
| `INTERNAL_ERROR` | 500 |

## 5. Authentication and roles

### Roles

| Role | Access |
|---|---|
| `customer` | Browse, cart, customer orders, checkout, and customer dashboard |
| `manager` | Manage only the store assigned by an admin and access only that store's products/orders |
| `admin` | Manage users, managers, stores, and global analytics |

Manager registration creates a `pending` backend user. A manager must be activated and assigned a store by an admin. Managers cannot activate themselves or choose their store.

### Public/private boundary

Public endpoints require no bearer token. Protected endpoints require a verified token and an active backend user. Manager endpoints require `active + manager`, and admin endpoints require `active + admin`.

## 6. Shared data conventions

- MongoDB ObjectIds are represented as 24-character hexadecimal strings.
- Money is stored and calculated in integer minor units.
- Currency is an ISO 4217 code; the default is `BDT` unless the implementation specifies otherwise.
- Pagination uses `page` and `limit`.
- Default sorting is explicit and deterministic; preferred public product default is `createdAt:desc`.
- Public product and category data excludes inactive or unpublished records.
- Request DTOs are allowlists; unknown fields are rejected or ignored according to implementation validation policy.
- Route parameters and request IDs are validated before database access.

### Pagination response

```json
{
  "success": true,
  "data": [],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 42,
    "totalPages": 3
  }
}
```

## 7. Planned endpoints

### Health

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/health` | Public | - | Service health and readiness status |

Expected `data`:

```json
{
  "status": "ok",
  "database": "connected"
}
```

### Categories

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/categories` | Public | - | List active categories |
| `GET` | `/api/v1/categories/:id` | Public | - | Get one active category |

Query parameters for list: `page`, `limit`, `q`, `sort`.

### Public products

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/products` | Public | - | Search, filter, and paginate active products |
| `GET` | `/api/v1/products/:id` | Public | - | Get one active product from an active store |

List query parameters:

| Parameter | Type | Constraints |
|---|---|---|
| `q` | string | Trimmed, reasonable maximum length |
| `category` | ObjectId string | Optional |
| `store` | ObjectId string | Optional |
| `minPrice` | integer minor units | Non-negative |
| `maxPrice` | integer minor units | Non-negative |
| `availability` | `in_stock \| out_of_stock` | Optional |
| `page` | integer | Minimum 1 |
| `limit` | integer | Bounded, for example 1–100 |
| `sort` | enum | `createdAt:desc`, `price:asc`, `price:desc`, `name:asc` |

Product response fields:

```json
{
  "_id": "507f1f77bcf86cd799439011",
  "storeId": "507f1f77bcf86cd799439012",
  "categoryId": "507f1f77bcf86cd799439013",
  "name": "Example product",
  "slug": "example-product",
  "description": "Example description",
  "imageUrl": "https://example.invalid/image.jpg",
  "unit": "kg",
  "price": 15000,
  "discountPrice": 12000,
  "stock": 20,
  "isActive": true
}
```

The public API returns only active products whose store is active.

### Stores

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/stores` | Public | - | List active stores for public discovery |
| `GET` | `/api/v1/stores/:id` | Public | - | Get one active store |

### Cart

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/cart` | Required | `customer` | Get the customer's cart |
| `PUT` | `/api/v1/cart/items` | Required | `customer` | Replace cart line item quantity |
| `DELETE` | `/api/v1/cart/items/:productId` | Required | `customer` | Remove one cart item |
| `DELETE` | `/api/v1/cart` | Required | `customer` | Clear the cart |

Add-to-cart request:

```json
{
  "productId": "507f1f77bcf86cd799439011",
  "quantity": 2
}
```

Cart quantity update uses the same DTO shape. The server verifies the product exists, is active, belongs to an active store, and has sufficient stock. The server recalculates current prices and totals rather than trusting submitted prices.

Cart contents are limited to one store. Mixed-store carts return `CROSS_STORE_CART`.

### Orders

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/orders` | Required | `customer` | Create an order from the server-calculated cart |
| `GET` | `/api/v1/orders` | Required | `customer`, `manager`, `admin` | List visible orders for the role |
| `GET` | `/api/v1/orders/:id` | Required | `customer`, `manager`, `admin` | Get an authorized order |
| `PATCH` | `/api/v1/orders/:id/cancel` | Required | `customer` | Cancel an eligible pending order |

Create-order request:

```json
{
  "deliveryDetails": {
    "recipientName": "Customer Name",
    "phone": "+8801XXXXXXXXX",
    "address": "Delivery address",
    "city": "City",
    "area": "Area",
    "notes": "Optional delivery notes"
  },
  "paymentMethod": "cash_on_delivery"
}
```

Server-created order fields include item snapshots, server-calculated subtotal, discount, delivery fee, total, customer, store, order status, and payment status. The server must never accept item prices, totals, or store IDs supplied by the browser.

Initial order states and payment states are finalized during implementation, but the API contract reserves explicit states rather than browser-derived values.

### Manager product management

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/manager/products` | Required | `manager` | List products for the assigned store |
| `POST` | `/api/v1/manager/products` | Required | `manager` | Create a product in the assigned store |
| `PATCH` | `/api/v1/manager/products/:id` | Required | `manager` | Update an owned product |
| `DELETE` | `/api/v1/manager/products/:id` | Required | `manager` | Deactivate or delete an owned product |

Create/update allowed fields are an explicit allowlist:

- `categoryId`
- `name`
- `slug`
- `description`
- `imageUrl`
- `unit`
- `price`
- `discountPrice`
- `stock`
- `isActive`

The server ignores or rejects `storeId`, ownership fields, and all client-authoritative role/status fields.

Every manager product query is scoped to the authenticated manager's assigned store.

### Manager orders

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/manager/orders` | Required | `manager` | List assigned-store orders |
| `PATCH` | `/api/v1/manager/orders/:id/status` | Required | `manager` | Advance an owned order to an allowed status |

Status update request:

```json
{
  "status": "confirmed"
}
```

Allowed transitions are finalized in the order implementation with explicit server-side validation. Store ownership is checked in every query.

### Admin

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/admin/overview` | Required | `admin` | Aggregated platform analytics |
| `GET` | `/api/v1/admin/managers` | Required | `admin` | List manager registrations |
| `PATCH` | `/api/v1/admin/managers/:id/activate` | Required | `admin` | Activate a pending manager |
| `PATCH` | `/api/v1/admin/managers/:id/disable` | Required | `admin` | Disable a manager |
| `GET` | `/api/v1/admin/stores` | Required | `admin` | List stores |
| `POST` | `/api/v1/admin/stores` | Required | `admin` | Create a store and assign an eligible manager |
| `PATCH` | `/api/v1/admin/stores/:id` | Required | `admin` | Update store and assignment fields |
| `GET` | `/api/v1/admin/transactions` | Required | `admin` | List persisted payment transactions |

Admin endpoints do not accept or trust role, status, owner ID, or payment status supplied from a customer-facing request outside their explicit administrative DTO.

### Customer dashboard

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/customer/overview` | Required | `customer` | Return the customer's order summary |

### Stripe payments

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/payments/stripe/checkout` | Required | `customer` | Create a Stripe Checkout Session or PaymentIntent |
| `POST` | `/api/v1/webhooks/stripe` | Stripe signature | - | Process verified Stripe events |

Checkout request:

```json
{
  "orderId": "507f1f77bcf86cd799439014"
}
```

The server verifies order ownership and recalculates the payable amount before creating a provider session. Browser-provided amount, currency, discount, and payment status are rejected.

The Stripe webhook uses the raw request body for signature verification. Browser redirect routes do not mark payments paid. Event IDs are persisted for idempotent processing.

### Image upload

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/uploads/image` | Required | `manager`, `admin` | Upload an allowed image through the server |

The upload validates MIME type and size, and uploads only to the server-configured image provider. Uploaded URLs are returned to the authorized caller.

### Assistant

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/assistant/chat` | Required or Public* | - | Answer a catalogue-grounded grocery question |

*Final public/authentication policy should match the frontend UX without reducing server-side rate limits or leaking provider data. Input length and request frequency are bounded.

Assistant request:

```json
{
  "message": "Which affordable vegetables are currently available?"
}
```

The backend supplies eligible catalogue context and never exposes provider credentials or internal prompts.

## 8. Data ownership and authorization rules

- Public product and store queries only return active resources.
- Customer queries are scoped to the authenticated customer.
- Manager product and order queries are scoped to the authenticated manager's assigned store.
- Cross-store manager access returns `403 FORBIDDEN` or `404 NOT_FOUND`, consistently without exposing that a protected resource exists.
- Admin actions are role-restricted and use explicit administrative DTOs.
- Backend user records are authoritative for role, status, and manager/store assignment.
- Prices, discounts, stock, order totals, payment status, and ownership are not accepted from browser request bodies.
- Product price and stock changes use allowed monetary and inventory validation.
- Stock decreases atomically and must never make stock negative.
- Cart and order calculations are performed from current server-side catalogue data.
- One store is allowed per cart and order. A mixed-store cart is rejected.
- Stripe redirects are UX only; payment webhooks or server-verified provider results are authoritative.

## 9. Inventory and payment safety

Inventory is reserved or decreased only through a stock-safe database operation. MongoDB transaction support depends on the deployed topology. If transactions are unavailable, the implementation must document and implement a compensating reservation strategy rather than relying on unchecked read-then-write logic.

The cart is cleared only after order creation is safely persisted. Payment-failure behavior must retain or release reservations according to the implementation's final order/payment state machine.

## 10. Frontend and backend dependencies

| Feature | Backend dependency | Frontend dependency |
|---|---|---|
| Authentication | Part 03 JWT verification and user synchronization | Part 10 Better Auth, role-aware routes |
| Stores/categories/products | Parts 03–04 models and public APIs | Parts 11–13 shop, details, and store management |
| Cart and checkout | Part 05 cart, pricing, stock, and order APIs | Parts 10 and 12 auth, delivery form, cart, and checkout |
| Payments | Part 06 Stripe checkout and webhooks | Part 12 success/failure/cancel states |
| Manager dashboard | Parts 04–07 store-scoped products/orders/analytics | Part 13 manager dashboard and workflows |
| Admin dashboard | Parts 03 and 07 activation, stores, analytics | Part 13 admin dashboard and workflows |
| Customer dashboard | Parts 05 and 07 customer order APIs | Part 13 customer dashboard/profile |
| Image upload | Part 08 ImgBB server proxy | Manager/admin product forms |
| Assistant | Part 08 Gemini server proxy | Part 14 assistant UX |
| Deployment and E2E | Parts 02–08 hardening and testing | Parts 09–14 responsive/E2E/deployment work |

## 11. Implementation part dependencies

The backend and frontend may proceed in parallel after this contract.

- Part 02 depends on Part 01 and establishes Express, TypeScript, Mongoose connection, and middleware foundations.
- Part 03 depends on Part 02 and defines Better Auth JWT verification and backend user synchronization.
- Part 04 depends on Part 03 and provides stores, categories, and public/manager products.
- Part 05 depends on Part 04 and provides cart and order creation.
- Part 06 depends on Part 05 and provides Stripe and payment state.
- Part 07 depends on Part 06 and provides role dashboards and analytics.
- Part 08 depends on Part 07 and provides uploads, assistant, hardening, and tests.
- Frontend Parts 09–10 depend on the shared layout and authentication foundations.
- Frontend Part 11 depends on the public catalogue APIs.
- Frontend Part 12 depends on cart/order/payment APIs.
- Frontend Part 13 depends on manager/admin/customer APIs.
- Frontend Part 14 depends on hardening and completed catalogue/dashboard integrations.

## 12. Unresolved implementation decisions

The following decisions are intentionally deferred rather than invented in this contract:

1. The frontend must confirm its pinned Better Auth version uses the documented JWT plugin defaults captured above; this backend repository does not contain the frontend Better Auth package.
2. Final initial order and payment state names and allowed transitions must be selected during Part 05/06.
3. The exact Stripe mode should be test by default; final provider request may use Checkout Session or PaymentIntent, not both.
4. MongoDB deployment topology determines whether transactions are available.
5. Final cart API REST shape is this contract's chosen explicit shape; no alternate client shape should be supported.
6. Public or authenticated assistant access is marked as a final UX decision and must be resolved consistently with rate limiting.
