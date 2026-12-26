# GreenBasket API Contract

## 1. Purpose and scope

This document is the source of truth for communication between the GreenBasket frontend and backend. It defines the backend architecture and API contract for the GreenBasket server.

The backend is responsible for authentication validation, authorization, data validation, prices, discounts, stock, order totals, payment state, and inventory. The frontend is responsible for presentation, navigation, form UX, client state, and displaying API results.

## 2. Current repository audit

### Existing technologies

- Runtime: Node.js
- Language: TypeScript with strict compiler settings
- HTTP framework: Express 5
- CORS middleware: `cors`
- Configuration package: `dotenv`
- Development runner: `tsx`
- Database ODM: Mongoose
- JWT/JWKS verification: `jose`
- Test runner: Node.js test runner through `tsx`
- Build output: `dist/server.js`

### Existing implementation

The server has a `src/app.ts` Express app and a separate `src/server.ts` startup entrypoint with graceful shutdown. It includes environment configuration, Mongoose connection setup, a health route, JSON parsing, not-found and centralized error middleware, Better Auth JWT verification through remote JWKS, backend user synchronization and profile routes, and role/store authorization helpers.

Feature modules under `src/modules/` implement categories, stores, products, carts, orders, Stripe payments and webhooks, analytics overviews, and admin manager and transaction endpoints. The server includes real Mongoose models, scoped queries and aggregation pipelines, demo seed data in `src/seed.ts`, and automated tests covering authentication, authorization, catalogue, cart, order, payment, analytics, and admin behavior.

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
| `413` | Request payload exceeds the allowed size |
| `422` | Input is valid but violates a domain rule |
| `429` | Too many requests |
| `500` | Unexpected server failure |
| `503` | An external provider or dependency is temporarily unavailable |

### Stable error codes

| Code | Typical status |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `UNAUTHENTICATED` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `EMAIL_ALREADY_EXISTS` | 409 |
| `RESOURCE_CONFLICT` | 409 |
| `MANAGER_NOT_ELIGIBLE` | 409 |
| `STORE_ASSIGNMENT_CONFLICT` | 409 |
| `ORDER_ALREADY_PAID` | 409 |
| `CROSS_STORE_CART` | 422 |
| `EMPTY_CART` | 422 |
| `PRODUCT_NOT_AVAILABLE` | 422 |
| `CATEGORY_NOT_AVAILABLE` | 422 |
| `INSUFFICIENT_STOCK` | 422 |
| `CART_TOTAL_OVERFLOW` | 422 |
| `ORDER_TOTAL_OVERFLOW` | 422 |
| `INVALID_ORDER_STATUS` | 422 |
| `MANAGER_PENDING` | 403 |
| `ACCOUNT_PENDING` | 403 |
| `USER_DISABLED` | 403 |
| `USER_NOT_REGISTERED` | 403 |
| `IDENTITY_PROFILE_INCOMPLETE` | 422 |
| `MANAGER_STORE_NOT_ASSIGNED` | 403 |
| `AUTH_PROVIDER_UNAVAILABLE` | 503 |
| `PAYMENT_SIGNATURE_INVALID` | 400 |
| `PAYMENT_SESSION_EXPIRATION_FAILED` | 503 |
| `UNSUPPORTED_IMAGE_TYPE` | 400 |
| `PAYLOAD_TOO_LARGE` | 413 |
| `IMAGE_UPLOAD_FAILED` | 503 |
| `ASSISTANT_UNAVAILABLE` | 503 |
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

### User onboarding and profile

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/users/me` | Required valid identity JWT | Any identity not yet registered in GreenBasket | Create the backend User record once |
| `GET` | `/api/v1/users/me` | Required valid identity JWT and registered backend User | Any registered role/status | Read the current backend profile |
| `PATCH` | `/api/v1/users/me` | Required | Any active registered role (`deliveryAddress` customer only) | Update the current user's editable profile |

Onboarding request:

```json
{
  "requestedRole": "customer"
}
```

`POST /api/v1/users/me` accepts exactly one request field: `requestedRole`, with value `customer` or `manager`. Admin cannot be requested. The backend takes `authSubject` from the verified JWT `sub` and profile identity fields from verified Better Auth user claims; it never accepts `authSubject`, `userId`, name, email, role, status, or `storeId` as trusted identity fields from the request body. A customer is created as `active`; a manager is created as `pending` with no assigned store.

With the configured Better Auth JWT plugin defaults, map the signed `name`, `email`, and `image` claims to backend `name`, `email`, and `photoUrl` respectively. If the required identity claims are absent or invalid, return `IDENTITY_PROFILE_INCOMPLETE`. A newly created record returns `201`; an already registered subject returns its existing profile with `200`. Both responses contain only the public profile fields (`name`, `email`, `photoUrl`, `deliveryAddress`, `role`, and `status`), never `authSubject` or `storeId`.

The onboarding request is only for a subject without a backend User record. If the subject already exists, return its existing record without changing its role, status, or store assignment, regardless of `requestedRole`. A conflicting email belonging to another subject returns `EMAIL_ALREADY_EXISTS`; do not silently link identities by email.

Email/password and Google OAuth both use the same flow: Better Auth first authenticates or creates its identity, then the frontend requests the role choice and calls `POST /api/v1/users/me` with the signed-in JWT. For Google sign-up, role selection happens after the OAuth callback if it has not already been captured; the verified Better Auth subject and profile claims are used the same way. A later Google sign-in for an already provisioned subject does not change its backend role.

`GET /api/v1/users/me` returns exactly the public backend profile fields below. It allows a registered pending or disabled user to read their own profile; it does not grant access to other protected resources.

```json
{
  "name": "Customer Name",
  "email": "customer@example.invalid",
  "photoUrl": null,
  "deliveryAddress": null,
  "role": "customer",
  "status": "active"
}
```

`deliveryAddress` is either `null` or a saved delivery-address object with exactly the fields `recipientName`, `phone`, `address`, `city`, and `area`:

```json
{
  "recipientName": "Customer Name",
  "phone": "+8801XXXXXXXXX",
  "address": "Delivery address",
  "city": "City",
  "area": "Area"
}
```

`PATCH /api/v1/users/me` accepts one or more of these fields:

```json
{
  "name": "Updated Name",
  "photoUrl": "https://images.example.invalid/profile.jpg",
  "deliveryAddress": {
    "recipientName": "Customer Name",
    "phone": "+8801XXXXXXXXX",
    "address": "Delivery address",
    "city": "City",
    "area": "Area"
  }
}
```

Only `name`, `photoUrl`, and `deliveryAddress` are editable here. Reject other fields, including `email`, `role`, `status`, `authSubject`, and `storeId`. `name` and `photoUrl` retain their existing rules. A pending or disabled user receives `403`; role, status, and manager assignment changes use separate authorized admin workflows. Send `"photoUrl": null` to remove the saved photo; the PATCH response returns the updated public profile with `photoUrl` either the saved URL or `null`.

`deliveryAddress` may be set only by an active `customer`; active managers and admins receive `403 FORBIDDEN` when including it in a PATCH request. To set it, provide all five fields with non-empty trimmed strings and no control characters, using the same limits as order delivery details: `recipientName` up to 100 characters, `phone` up to 30, `address` up to 300, `city` up to 100, and `area` up to 100. Unknown or missing delivery-address fields (including `notes`) are rejected with `400 VALIDATION_ERROR`. Send `"deliveryAddress": null` to clear the saved address; the PATCH response returns the updated public profile with `deliveryAddress` either the saved object or `null`.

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

## 7. API endpoints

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
| `GET` | `/api/v1/admin/categories` | Required | `admin` | List categories, including inactive ones |
| `POST` | `/api/v1/admin/categories` | Required | `admin` | Create a category |
| `PATCH` | `/api/v1/admin/categories/:id` | Required | `admin` | Update category details |
| `PATCH` | `/api/v1/admin/categories/:id/deactivate` | Required | `admin` | Deactivate a category |

Query parameters for public and admin category lists: `page`, `limit`, `q`, and `sort`. `page` starts at 1; `limit` is bounded to 1–100; `q` searches category name, slug, and description; supported sorts are `createdAt:desc`, `name:asc`, and `name:desc`. The public list and detail routes return active categories only. Admin lists include inactive categories.

Admin create/update fields are `name`, `slug`, `description`, and `imageUrl`. Create requires `name` and `slug` and defaults the category to active. Names and slugs are at most 100 characters; slugs use lowercase letters, digits, and single hyphens. Descriptions are at most 500 characters and image URLs must use HTTP or HTTPS. `description` and `imageUrl` accept `null` to clear them, and empty or whitespace-only strings for those fields are also stored and returned as `null`; `name` and `slug` cannot be `null`. Reject fields outside this allowlist; `isActive` changes only through the deactivate endpoint. Deactivation is a soft state change; it does not delete categories, products, or historical order snapshots. Products in inactive categories are hidden from public product results and cart results, cannot be added or updated in carts, and cannot be ordered. Cart totals exclude hidden products. Category slugs are unique.

Category response fields (single-category endpoints return this DTO directly in `data`):

```json
{
  "_id": "507f1f77bcf86cd799439013",
  "name": "Fresh Produce",
  "slug": "fresh-produce",
  "description": null,
  "imageUrl": null,
  "isActive": true,
  "createdAt": "2026-12-22T00:00:00.000Z",
  "updatedAt": "2026-12-22T00:00:00.000Z"
}
```

Both public and admin category list endpoints return `data` as `{ "items": [CategoryDto], "page", "limit", "total", "totalPages" }` rather than using `meta`. In particular, `GET /api/v1/admin/categories` returns `items`, `page`, `limit`, `total`, and `totalPages` inside `data` and returns no top-level `meta`.

### Public products

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/products` | Public | - | Search, filter, and paginate active products |
| `GET` | `/api/v1/products/:id` | Public | - | Get one active product from an active store and category |

List query parameters:

| Parameter | Type | Constraints |
|---|---|---|
| `q` | string | Optional, trimmed, up to 100 characters; searches name, slug, and description |
| `category` | ObjectId string | Optional |
| `store` | ObjectId string | Optional |
| `minPrice` | integer minor units | Optional, non-negative; inclusive |
| `maxPrice` | integer minor units | Optional, non-negative; inclusive |
| `availability` | `in_stock \| out_of_stock` | Optional |
| `hasDiscount` | `true` | Optional; when true, returns products with a configured `discountPrice` |
| `page` | integer | Optional, minimum 1; defaults to 1 |
| `limit` | integer | Optional, bounded 1–100; defaults to 20 |
| `sort` | enum | `createdAt:desc`, `price:asc`, `price:desc`, `name:asc` |

Filters are combined with AND. `hasDiscount` accepts only the value `true`; other values are invalid. Price filtering and `price:asc`/`price:desc` sorting use the customer price: `discountPrice` when present, otherwise `price`. Sorting is deterministic, using `_id` as the tie-breaker. Invalid or unknown query parameters are rejected. The result list is returned in `data`, with pagination fields in `meta`.

Product response fields:

```json
{
  "_id": "507f1f77bcf86cd799439011",
  "storeId": "507f1f77bcf86cd799439012",
  "storeName": "GreenBasket Market",
  "categoryId": "507f1f77bcf86cd799439013",
  "categoryName": "Fresh Produce",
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

The public list and detail responses include `storeName` and `categoryName`. The public API returns only active products whose store and category are active.

Product `price`, `discountPrice`, and price filters are integer minor units. `price` must be a positive safe integer; optional `discountPrice` must be a non-negative integer less than `price`. `stock` is a non-negative integer. Product `unit` is a non-empty string of at most 30 characters. Product slugs are unique within each store.

### Stores

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/stores` | Public | - | List active stores for public discovery |
| `GET` | `/api/v1/stores/:id` | Public | - | Get one active store |

Public store reads return active stores and omit manager assignment details. Admin list reads include active and inactive stores. Admin store responses use these fields:

```json
{
  "_id": "507f1f77bcf86cd799439012",
  "name": "GreenBasket Market",
  "slug": "greenbasket-market",
  "description": null,
  "address": null,
  "contact": null,
  "status": "active",
  "managerId": "507f1f77bcf86cd799439014",
  "createdAt": "2026-12-22T00:00:00.000Z",
  "updatedAt": "2026-12-22T00:00:00.000Z"
}
```

`GET /api/v1/admin/stores` returns a plain array of these store DTOs directly in `data` (`data: [...]`) with no pagination wrapper and no `meta`. `POST /api/v1/admin/stores` and `PATCH /api/v1/admin/stores/:id` return one store DTO directly in `data`. Public store reads use the same fields except `managerId` is omitted.

Admin store creation accepts `name`, `slug`, `managerId`, and optional string fields `description`, `address`, `contact`, and `status` (`active` or `inactive`; defaults to `active`). Store updates accept the same fields, all optional; `managerId` changes the assigned manager. `description`, `address`, and `contact` accept `null` to clear them, and empty or whitespace-only strings for those fields are also stored and returned as `null`; `name`, `slug`, `status`, and `managerId` cannot be `null` (`managerId` must be a valid MongoDB ObjectId). Names and slugs are at most 100 characters; descriptions 500, addresses 300, and contacts 100. Reject unknown fields. Store slugs and manager assignments are unique.

Only an active backend user with role `manager` and no existing `storeId` is eligible for assignment. The manager ID must be a MongoDB ObjectId. Creating a store and assigning the manager, or reassigning an existing store, updates the Store and User assignment atomically in a MongoDB transaction. Reassignment removes the prior manager's `storeId`. A manager cannot assign themselves; only admins can create or update these assignments.

### Cart

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/cart` | Required | `customer` | Get the customer's cart |
| `PUT` | `/api/v1/cart/items` | Required | `customer` | Set a cart line item's quantity |
| `DELETE` | `/api/v1/cart/items/:productId` | Required | `customer` | Remove one cart item |
| `DELETE` | `/api/v1/cart` | Required | `customer` | Clear the cart |

Add-to-cart request:

```json
{
  "productId": "507f1f77bcf86cd799439011",
  "quantity": 2
}
```

`PUT /api/v1/cart/items` sets the quantity to the submitted positive safe integer; it does not increment the existing quantity. The requested quantity must not exceed current stock. The server verifies the product exists and is active, and belongs to an active store and category. Unavailable products return `PRODUCT_NOT_AVAILABLE`; insufficient stock returns `INSUFFICIENT_STOCK`. The server recalculates current prices and totals rather than trusting submitted prices.

Cart contents are limited to one store. Mixed-store carts return `CROSS_STORE_CART`. The cart persists only the customer, product references, and quantities; it does not snapshot prices or totals.

`GET /api/v1/cart` returns current catalogue-derived line data:

```json
{
  "items": [
    {
      "productId": "507f1f77bcf86cd799439011",
      "name": "Example product",
      "imageUrl": "https://example.invalid/image.jpg",
      "unit": "kg",
      "quantity": 2,
      "unitPrice": 15000,
      "discount": 6000,
      "lineTotal": 24000
    }
  ],
  "totalQuantity": 2,
  "totals": {
    "subtotal": 30000,
    "discount": 6000,
    "total": 24000,
    "currency": "BDT"
  }
}
```

`subtotal` is the current pre-discount item sum; `total` is the current payable item sum. Delivery fees are calculated when an order is created and are not included in cart totals.
Cart item `unitPrice` is the current pre-discount unit price, `discount` is the line's total discount, and `lineTotal` is the current payable amount for that line.
Inactive products and products in inactive stores or categories are omitted from cart responses and totals; cart mutations and order creation reject such products. Cart lines use integer minor units, and a total that cannot be represented safely as an integer returns `CART_TOTAL_OVERFLOW`.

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

`paymentMethod` accepts only `stripe` or `cash_on_delivery`. Server-created order fields include item snapshots, server-calculated subtotal, discount, delivery fee, total, customer, store, order status, and payment status. The server must never accept item prices, totals, payment status, order status, or store IDs supplied by the browser.

Delivery details require `recipientName`, `phone`, `address`, `city`, and `area`; optional `notes` is allowed. Length limits are 100, 30, 300, 100, 100, and 500 characters respectively. The server charges a fixed delivery fee of 6000 integer minor units (BDT 60) per order using the named `DELIVERY_FEE_MINOR_UNITS` constant. The client cannot submit or override this fee.

Order statuses, in forward progression order, are `pending`, `confirmed`, `processing`, `ready_for_delivery`, `out_for_delivery`, and `delivered`. A manager can move an order forward exactly one step per status update. `cancelled` is terminal and is not part of forward progression.

Paid orders cannot be cancelled. Customers may cancel only while an unpaid order is `pending`. Managers may cancel only an unpaid order before `ready_for_delivery` (while status is `pending`, `confirmed`, or `processing`). Cancellation restores the order's reserved/decremented stock exactly once. No other user-requested status changes are accepted.

For an unpaid Stripe order, the server first expires or confirms expiration of its Checkout Session. If Stripe reports the session completed/paid, cancellation is rejected with `ORDER_ALREADY_PAID` and stock is not restored. If expiration fails or cannot be confirmed, the order remains unchanged and the server returns retryable `503 PAYMENT_SESSION_EXPIRATION_FAILED`; stock is not restored. After expiration is confirmed, the server cancels the order and restores stock in a MongoDB transaction. This avoids holding a database transaction open during the Stripe request.

Order creation reserves stock regardless of payment method. `POST /api/v1/orders` does not create a Stripe Checkout Session or call Stripe; Stripe orders remain unpaid until payment is confirmed through the Stripe checkout and webhook flow. A failed or declined payment does not release reserved stock. An unpaid Stripe order retains its reservation while its Checkout Session is open; sessions expire approximately 31 minutes after creation. Cancellation of an unpaid Stripe order confirms session expiration with Stripe first and returns retryable `503 PAYMENT_SESSION_EXPIRATION_FAILED` when expiration cannot be confirmed, leaving the order and stock unchanged. A verified `checkout.session.expired` event cancels the associated unpaid Stripe order and restores its stock in a MongoDB transaction exactly once, guarded by order state and idempotent event processing.

`paymentStatus` is `unpaid` or `paid`. Stripe payments become paid only after verified provider confirmation. Cash-on-delivery orders remain unpaid until the order transitions to `delivered`, at which point the backend marks them paid.

In order items, `unitPrice` is the pre-discount unit price, `discount` is the line's total discount, and `lineTotal` is that line's payable amount. Order `subtotal` is the pre-discount item sum; `total` is `subtotal - discount + deliveryFee`.

Order response fields:

```json
{
  "id": "507f1f77bcf86cd799439014",
  "orderNumber": "GB-202600001",
  "customerId": "507f1f77bcf86cd799439015",
  "storeId": "507f1f77bcf86cd799439012",
  "items": [
    {
      "productId": "507f1f77bcf86cd799439011",
      "productName": "Example product",
      "unit": "kg",
      "quantity": 2,
      "unitPrice": 15000,
      "discount": 6000,
      "lineTotal": 24000
    }
  ],
  "deliveryDetails": {
    "recipientName": "Customer Name",
    "phone": "+8801XXXXXXXXX",
    "address": "Delivery address",
    "city": "City",
    "area": "Area",
    "notes": "Optional delivery notes"
  },
  "totals": {
    "subtotal": 30000,
    "discount": 6000,
    "deliveryFee": 6000,
    "total": 30000,
    "currency": "BDT"
  },
  "paymentMethod": "cash_on_delivery",
  "paymentStatus": "unpaid",
  "status": "pending",
  "createdAt": "2026-12-22T00:00:00.000Z",
  "updatedAt": "2026-12-22T00:00:00.000Z"
}
```

Order lists use the standard pagination response. Customer results are scoped to their identity; manager results are scoped to their assigned store; admin results are platform-wide.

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

Creation requires `categoryId`, `name`, `slug`, `description`, `imageUrl`, `unit`, `price`, and `stock`. `discountPrice` and `isActive` are optional; new products default to active. On update, send `"discountPrice": null` to remove an existing discount; the response returns `discountPrice: null` and the customer price reverts to `price`. Updates accept any non-empty subset of the allowlisted fields. The category must exist and be active on creation or when changed. The server ignores or rejects `storeId`, ownership fields, and all client-authoritative role/status fields; it derives `storeId` from the authenticated manager's database-assigned store.

Every manager product query is scoped to the authenticated manager's assigned store.

Manager product list, create, update, and deactivate responses use the same Product response fields as public products, including `storeName` and `categoryName`.

`DELETE /api/v1/manager/products/:id` safely deactivates the owned product (`isActive: false`) rather than deleting it, preserving records that may be referenced by order history.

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

`status` accepts the next forward status or `cancelled` when the manager cancellation rule above permits it. The server validates each transition and scopes every query to the manager's assigned store.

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
| `GET` | `/api/v1/admin/transactions` | Required | `admin` | List Stripe and Cash on Delivery transactions with optional status filter |

Admin endpoints do not accept or trust role, status, owner ID, or payment status supplied from a customer-facing request outside their explicit administrative DTO.

Admin manager endpoints return manager DTOs with these fields:

```json
{
  "id": "507f1f77bcf86cd799439014",
  "name": "Manager Name",
  "email": "manager@example.com",
  "photoUrl": null,
  "role": "manager",
  "status": "pending",
  "storeId": null,
  "storeName": null,
  "createdAt": "2026-12-22T00:00:00.000Z"
}
```

- `GET /api/v1/admin/managers` returns an array of manager DTOs sorted by `createdAt` descending, then `_id` descending. `authSubject` is never returned. `photoUrl` is `null` when unset; `storeId` and `storeName` are `null` when the manager has no assigned store.
- `PATCH /api/v1/admin/managers/:id/activate` requires a valid MongoDB ObjectId and no non-empty request body (`400 VALIDATION_ERROR` otherwise). Only a manager with `role: "manager"` and `status: "pending"` can be activated. Activation sets `status` to `"active"`, does not assign a store, and returns the updated manager DTO. A missing or non-manager user returns `404 NOT_FOUND`; a manager that is not pending returns `409 RESOURCE_CONFLICT`.
- `PATCH /api/v1/admin/managers/:id/disable` uses the same ID/body validation. It applies to any manager whose `status` is not `"disabled"`, sets `status` to `"disabled"`, does not clear the manager's `storeId` or the store's `managerId`, and returns the updated manager DTO. A missing or non-manager user returns `404 NOT_FOUND`; a manager that is already disabled returns `409 RESOURCE_CONFLICT`.

Admin category list query parameters: `page`, `limit`, `q`, and `sort`. Create/update body allowlists are `name`, `slug`, `description`, and `imageUrl`; category `isActive` is changed through the deactivate endpoint rather than arbitrary updates. `description` and `imageUrl` accept `null` to clear them (empty or whitespace-only strings are also stored and returned as `null`); `name` and `slug` cannot be `null`.

Admin category response fields are `_id`, `name`, `slug`, `description`, `imageUrl`, `isActive`, `createdAt`, and `updatedAt`. `GET /api/v1/admin/categories` returns `{ items, page, limit, total, totalPages }` inside `data`, not in `meta`; single-category admin endpoints return one category DTO directly in `data`.

Admin store response fields are `_id`, `name`, `slug`, `description`, `address`, `contact`, `status`, `managerId`, `createdAt`, and `updatedAt`. `description`, `address`, and `contact` accept `null` on create/update to clear them. `GET /api/v1/admin/stores` returns a plain array of store DTOs directly in `data`, not a pagination object and with no `meta`.

Admin overview response:

```json
{
  "summary": {
    "totalUsers": 120,
    "totalCustomers": 100,
    "totalManagers": 18,
    "pendingManagers": 2,
    "totalStores": 18,
    "totalCategories": 12,
    "totalProducts": 240,
    "totalOrders": 560,
    "paidRevenue": 12345000,
    "currency": "BDT"
  },
  "ordersByStatus": [
    { "status": "pending", "count": 12 },
    { "status": "delivered", "count": 420 }
  ],
  "salesChart": [
    { "date": "2026-12-21", "orderCount": 24, "revenue": 582000 }
  ]
}
```

`paidRevenue` and chart `revenue` are integer minor units and include only paid transactions. All overview charts cover the last 30 calendar days, grouped by day in the `Asia/Dhaka` timezone. Chart entries contain ISO `date` (`YYYY-MM-DD`), `orderCount`, and `revenue`; dates are ordered chronologically.

Admin transaction list accepts only `paymentStatus=unpaid|paid`, `page`, and `limit`. `page` defaults to `1` and must be an integer `>= 1`; `limit` defaults to `20` and must be an integer from `1` to `100`. Invalid or unknown query values return `400 VALIDATION_ERROR`.

The transaction list is a union of persisted Stripe payment records and Cash on Delivery orders (`paymentMethod: "cash_on_delivery"`). The optional `paymentStatus` filter is applied to both sources. Results from both sources are ordered by `createdAt` descending, then `_id` descending, and paginated together with the standard pagination `meta` (`page`, `limit`, `total`, `totalPages`).

Transaction response fields:

```json
{
  "id": "507f1f77bcf86cd799439016",
  "orderId": "507f1f77bcf86cd799439014",
  "orderNumber": "GB-202600001",
  "customerId": "507f1f77bcf86cd799439015",
  "storeId": "507f1f77bcf86cd799439012",
  "paymentMethod": "stripe",
  "amount": 24000,
  "currency": "BDT",
  "paymentStatus": "paid",
  "providerReference": "stripe-session-or-payment-id",
  "createdAt": "2026-12-22T00:00:00.000Z",
  "paidAt": "2026-12-22T00:05:00.000Z"
}
```

For Stripe records, `providerReference` is the persisted provider reference and `paidAt` is `null` until paid. For Cash on Delivery orders, both `id` and `orderId` are the order's `_id`; `orderNumber`, `customerId`, `storeId`, `paymentMethod: "cash_on_delivery"`, and `paymentStatus` come from the order; `amount` is `totals.total`; `currency` is `totals.currency`; `providerReference` is always `null` (COD has no Stripe provider reference); `createdAt` is the order's `createdAt`; and `paidAt` is the order's `updatedAt` when the order is paid, otherwise `null`.

### Customer dashboard

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/customer/overview` | Required | `customer` | Return the customer's order summary |

Customer overview response:

```json
{
  "summary": {
    "totalOrders": 18,
    "pendingOrders": 2,
    "deliveredOrders": 15,
    "cancelledOrders": 1,
    "totalSpent": 835000,
    "currency": "BDT"
  },
  "spendingChart": [
    { "date": "2026-12-21", "amount": 125000 }
  ],
  "recentOrders": [
    {
      "id": "507f1f77bcf86cd799439014",
      "orderNumber": "GB-202600001",
      "status": "delivered",
      "paymentStatus": "paid",
      "total": 24000,
      "currency": "BDT",
      "createdAt": "2026-12-21T00:00:00.000Z"
    }
  ]
}
```

`cancelledOrders` counts the customer's orders with status `cancelled`. `totalSpent` and spending chart `amount` are integer minor units and include only paid orders. The spending chart covers the same last 30 calendar days in `Asia/Dhaka`, grouped by ISO date (`YYYY-MM-DD`) and ordered chronologically.

### Manager dashboard

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/v1/manager/overview` | Required | `manager` | Return assigned-store metrics and charts |

Manager overview response:

```json
{
  "summary": {
    "totalProducts": 42,
    "lowStockProducts": 4,
    "totalOrders": 95,
    "pendingOrders": 7,
    "paidRevenue": 2750000,
    "currency": "BDT"
  },
  "ordersByStatus": [
    { "status": "pending", "count": 7 },
    { "status": "delivered", "count": 70 }
  ],
  "salesChart": [
    { "date": "2026-12-21", "orderCount": 5, "revenue": 125000 }
  ],
  "recentOrders": [
    {
      "id": "507f1f77bcf86cd799439014",
      "orderNumber": "GB-202600001",
      "status": "processing",
      "paymentStatus": "unpaid",
      "total": 24000,
      "currency": "BDT",
      "createdAt": "2026-12-21T00:00:00.000Z"
    }
  ]
}
```

All manager overview fields, `ordersByStatus`, `salesChart`, and `recentOrders` are scoped to the manager's database-assigned store. Low stock means `stock <= 5`; `lowStockProducts` counts products in that store whose `stock` satisfies `stock <= 5`. `totalProducts` counts all products in that store, `totalOrders` counts that store's orders, and `pendingOrders` counts those with status `pending`. `paidRevenue` is integer minor units summed from `totals.total` for that store's `paymentStatus: "paid"` orders. `salesChart` covers the last 30 calendar days in `Asia/Dhaka`, grouping by ISO `date` (`YYYY-MM-DD`) in chronological order with `orderCount` for all orders and `revenue` only for paid orders. `recentOrders` contains the 5 most recent orders for that store (`createdAt` descending, then `_id` descending) with fields `{ id, orderNumber, status, paymentStatus, total, currency, createdAt }`.

### Stripe payments

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/payments/stripe/checkout` | Required | `customer` | Create a Stripe Checkout Session |
| `POST` | `/api/v1/webhooks/stripe` | Stripe signature | - | Process verified Stripe events |

Checkout request:

```json
{
  "orderId": "507f1f77bcf86cd799439014"
}
```

Checkout response (`200`):

```json
{
  "success": true,
  "data": {
    "orderId": "507f1f77bcf86cd799439014",
    "orderNumber": "GB-202600001",
    "paymentId": "507f1f77bcf86cd799439015",
    "providerReference": "cs_test_a1B2c3D4",
    "checkoutUrl": "https://checkout.stripe.com/c/pay/cs_test_a1B2c3D4",
    "amount": 24000,
    "currency": "BDT"
  }
}
```

The response `data` fields are:

- `orderId`: the backend order ID being paid.
- `orderNumber`: the order's human-readable order number.
- `paymentId`: the persisted backend payment record ID.
- `providerReference`: the Stripe Checkout Session ID.
- `checkoutUrl`: the Stripe-hosted Checkout URL to redirect the customer to.
- `amount`: the server-calculated payable amount in integer minor units.
- `currency`: the ISO 4217 currency code.

The response does not include `paymentStatus`, `paidAt`, or any client-trusted payment state; payment confirmation still comes only from verified Stripe webhooks.

The checkout endpoint is rate limited to **10 checkouts per 60-second window per authenticated customer**. The limit is enforced in memory per server process and returns `429 RATE_LIMITED` with a `Retry-After` header in seconds when exhausted.

The server verifies order ownership and recalculates the payable amount before creating a provider session. Browser-provided amount, currency, discount, payment status, and email are rejected. Stripe Checkout Session `customer_email` is taken only from the authenticated backend user record, never from the request body or JWT email claims.

The server constructs Stripe Checkout return URLs from the existing `BETTER_AUTH_URL` server environment variable, which is also the frontend origin for this application. Configure it as the frontend origin (scheme and host, without a path); production must use HTTPS. Clients cannot supply arbitrary redirect URLs:

```text
Success: {BETTER_AUTH_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}
Cancel:  {BETTER_AUTH_URL}/checkout/cancel?orderId={ORDER_ID}
Failure UI: {BETTER_AUTH_URL}/checkout/fail
```

The success page uses `session_id` only to retrieve order/payment state; the redirect itself never marks a payment paid. Stripe Checkout has no provider `failure_url`: Stripe displays payment errors in its hosted checkout, while checkout-creation errors return the standard API error response for the frontend to display. `/checkout/fail` is an application UI route, not a Stripe redirect URL.

The Stripe webhook uses the raw request body for signature verification. Event IDs are persisted for idempotent processing. The checkout response contains the provider checkout URL and the created order/payment reference, not a trusted client payment state. For customer- or manager-requested cancellation of an unpaid Stripe order, expire or confirm expiration of the associated Checkout Session before changing the order. Paid orders are not cancellable, so refunds are not part of this version.

### Image upload

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/uploads/image` | Required | `manager`, `admin` | Upload an allowed image through the server |

The endpoint requires an active `manager` or `admin` backend user. Customers receive `403 FORBIDDEN`; pending and disabled accounts are rejected by the shared account-status rules.

Request: `multipart/form-data` containing exactly one file part named `image`:

```text
Content-Type: multipart/form-data; boundary=...
Content-Disposition: form-data; name="image"; filename="product.png"
Content-Type: image/png
```

- Allowed detected image types are JPEG (`image/jpeg`), PNG (`image/png`), WebP (`image/webp`), and GIF (`image/gif`). The server detects the type from the file bytes. If a part `Content-Type` is supplied, it must match the detected type; an `image/jpg` alias is normalized to `image/jpeg`.
- Maximum image size is **4 MB** (`4 * 1024 * 1024` bytes). The multipart body parser allows up to 4 MB plus 64 KB of multipart overhead; larger request bodies return `413 PAYLOAD_TOO_LARGE`.
- Arbitrary remote image URLs, JSON bodies, additional form fields or additional file parts are rejected. Empty files and malformed multipart bodies return `400 VALIDATION_ERROR`.
- Rate limit: **20 upload requests per 60-second window per authenticated user**. The limit is enforced in memory per server process and returns `429 RATE_LIMITED` with a `Retry-After` header in seconds when exhausted. A provider rate-limit response is also mapped to `429 RATE_LIMITED` with `Retry-After` when the provider supplies a valid retry delay.

The server sends the validated bytes to ImgBB using the server-only `IMGBB_API_KEY` environment variable. The API key, provider request details, delete URL, and internal provider IDs are never returned to clients. Only safe HTTP(S) image URLs and metadata are returned.

Upload response (`200`):

```json
{
  "success": true,
  "data": {
    "url": "https://i.ibb.co/example/product.png",
    "displayUrl": "https://i.ibb.co/example/product-display.png",
    "width": 1200,
    "height": 800,
    "size": 245760,
    "mimeType": "image/png"
  }
}
```

`displayUrl` is the provider display URL when present and otherwise equals `url`. `width` and `height` are non-negative integers or `null` when the provider does not return them. `size` is the validated image byte length.

Upload errors:

| Status | Code | Condition |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Missing/malformed multipart body, missing `image` field, or empty file |
| `400` | `UNSUPPORTED_IMAGE_TYPE` | Unsupported bytes or declared/actual MIME mismatch |
| `413` | `PAYLOAD_TOO_LARGE` | Image exceeds 4 MB or multipart request exceeds the parser limit |
| `429` | `RATE_LIMITED` | Local per-user limit or upstream ImgBB rate limit exceeded |
| `503` | `IMAGE_UPLOAD_FAILED` | ImgBB is unavailable, returns an error, or returns an invalid/unsafe response |

### Assistant

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/v1/assistant/chat` | Required | `customer` | Answer a catalogue-grounded grocery question |

The endpoint is limited to active signed-in customers. Managers and admins receive `403 FORBIDDEN`; pending and disabled accounts are rejected by the shared account-status rules.

Assistant request:

```json
{
  "message": "Which affordable vegetables are currently available?"
}
```

- The JSON body must contain exactly one field, `message`, which must be a string. Unknown fields are rejected.
- After trimming surrounding whitespace, `message` must contain **1 to 1000 characters** and must not contain control characters. Empty, oversized, unknown-field, or malformed bodies return `400 VALIDATION_ERROR` (invalid JSON returns `400 INVALID_JSON`; bodies over the global 100 KB JSON limit return `413 PAYLOAD_TOO_LARGE`).
- Rate limit: **10 assistant requests per 60-second window per authenticated customer**. The limit is enforced in memory per server process and returns `429 RATE_LIMITED` with a `Retry-After` header in seconds when exhausted. A provider rate-limit response is also mapped to `429 RATE_LIMITED` with `Retry-After` when the provider supplies a valid retry delay.
- The endpoint is stateless; no chat history is stored by this backend.

The server uses the server-only `GEMINI_API_KEY` environment variable and the configurable `GEMINI_MODEL` environment variable (default `gemini-helium`) with the Gemini Interactions API. Credentials and system instructions are never returned to clients.

For each request, the backend selects a bounded set of public catalogue facts: active products with `stock > 0` that belong to an active store and an active category. Keyword matching uses escaped message tokens (at most 8) and is bounded to at most 24 products; if no keyword match exists, a bounded active-product list is used. Only public product fields (`name`, `description`, `unit`, `price`, `discountPrice`, `stock`, `storeName`, `categoryName`) are included in the model context, with prices formatted as BDT.

The system instruction restricts the model to the supplied catalogue facts, prohibits inventing products, prices, discounts, stock, stores, or policies, and prohibits revealing internal prompts or secrets. The model cannot place orders, reserve stock, change prices or carts/orders, authorize purchases, or process payments; customers must use the storefront cart and checkout for transactions. Model output is treated as text only and cannot mutate application state.

Assistant response (`200`):

```json
{
  "success": true,
  "data": {
    "answer": "Fresh Apples are available at GreenBasket Market for BDT 120.00 per kg."
  }
}
```

`answer` is trimmed and bounded to at most 4000 characters. If the upstream provider returns no usable text, the server returns `503 ASSISTANT_UNAVAILABLE`.

Assistant errors:

| Status | Code | Condition |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Invalid request shape, empty message, message over 1000 characters, or control characters |
| `401` | `UNAUTHENTICATED` | Missing or invalid bearer token |
| `403` | `FORBIDDEN` / account status codes | Authenticated user is not an active customer |
| `429` | `RATE_LIMITED` | Local per-customer limit or upstream Gemini rate limit exceeded |
| `503` | `ASSISTANT_UNAVAILABLE` | Gemini is unavailable, returns an error or invalid response, or returns an empty answer |

## 8. Data ownership and authorization rules

- Public product and store queries only return active resources; public products must also belong to an active category.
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

Order creation and cancellation use MongoDB transactions to persist order/cart/payment state and inventory changes atomically. The deployment target is MongoDB Atlas, which must be configured as a replica set; standalone MongoDB is unsupported. Order creation reserves/decrements stock in the same transaction that creates the order and clears the cart. Cancellation restores stock in the same transaction that marks the order cancelled. For Stripe orders, the Checkout Session must be confirmed expired before that transaction begins.

No background reconciliation job is planned in this version. The backend relies on Stripe webhook retries and idempotent webhook processing, including for `checkout.session.expired`; if retries are exhausted, no automatic reconciliation is performed.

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

## 12. Open product and frontend decisions

The following product and frontend integration details remain:

1. The checkout return paths are defined above; the frontend must implement matching pages at those paths.
2. Stripe Checkout does not support a provider `failure_url`; `/checkout/fail` is only an application UI route.
