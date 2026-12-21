# GreenBasket — Senior Engineer Project Plan

## 1. Source of truth and scope

This plan defines the agreed scope and requirements for the GreenBasket Smart Grocery Marketplace & Delivery System.

Required capabilities include:
- Public home page with three grocery-themed hero slides, dynamic featured products, offers, benefits and at least two extra sections.
- Responsive navbar/footer; Shop, category filtering, product details, product search and pagination.
- Email/password and Google authentication; password validation; customer and store-manager registration.
- Admin dashboard, manager dashboard and customer dashboard with real API data.
- Store and product management, inventory, order processing, customer cart, checkout, delivery details, order history and cancellation.
- Stripe payment flow with success/fail/cancel handling and persisted transaction status.
- Gemini grocery assistant grounded in available catalogue data.
- Loading, skeleton, error, 404 and empty states.
- Aggregation-based analytics, role-based authorization, pagination and deployment reliability.
- README and at least 20 meaningful client commits and 12 meaningful server commits.

Wishlist, coupons and reviews are explicitly optional. Do not implement them until all mandatory and challenge requirements work.

## 2. Architecture and ownership

### Frontend repository
Next.js App Router, TypeScript, existing Shadcn components, Better Auth, Motion only where useful. Frontend owns presentation, navigation, forms, client-side state and calls to the API. It must not own authoritative prices, stock, permissions or payment status.

### Backend repository
Express + TypeScript + Mongoose + MongoDB. Backend owns validation, domain rules, authorization, inventory, pricing, order creation, Stripe integration, ImgBB proxying, Gemini requests and analytics.

### Authentication boundary
Better Auth is the identity/session authority. Integrate its documented JWT capability (or another documented server-side token-issuance path) so the frontend can send a short-lived signed bearer token to Express. Express verifies signature, issuer/audience, expiry and subject using the documented key/JWKS strategy. Map the authenticated subject to the backend user record. Do not invent a shared secret or trust a user ID sent in the request body. Confirm the exact Better Auth plugin/API against the installed version's official documentation before coding. Never implement two independent password stores.

Google OAuth is configured in Better Auth. The backend trusts only verified tokens, not frontend claims. Keep roles and manager activation state authoritative in the backend database; synchronize the identity subject safely on first authenticated request or through a documented trusted hook.

### Data model proposal
- `User`: authSubject, name, email (normalized/unique), photoUrl, role (`customer | manager | admin`), status (`pending | active | disabled`), timestamps.
- `Store`: managerId, name, slug, description, address/contact, status, timestamps.
- `Category`: name, slug, image/description, active, timestamps.
- `Product`: storeId, categoryId, name, slug, description, imageUrl, unit, price, discountPrice (optional), stock, isActive, timestamps.
- `Cart`: customerId (unique), items containing productId and quantity; derive prices from current product data.
- `Order`: orderNumber, customerId, storeId, item snapshots, delivery details, subtotal, discount, deliveryFee, total, paymentMethod, paymentStatus, orderStatus, timestamps.
- `Payment`: orderId, provider, providerReference, amount, currency, status, event identifiers, paidAt, timestamps.
Use Mongoose ObjectId references, indexes and schema validation. Keep model fields minimal and aligned to actual features.

### Important domain decisions
- One store per checkout/order initially. Reject mixed-store carts with a clear message. This is simpler and makes manager ownership and fulfilment unambiguous.
- Manager registration creates a pending manager account; Admin activates it and assigns/creates the store. A manager cannot self-assign a store or activate themselves.
- Admin is provisioned through a protected one-time seed procedure, never public signup.
- Cart stores product references and quantities; server recalculates current price, discount and availability at checkout.
- Order item snapshots preserve the purchased product name, unit and price if the catalogue changes later.
- Inventory must not go negative. Use atomic conditional updates; use MongoDB transactions only when deployment topology supports them. If a transaction is unavailable, implement a safe reservation/compensation strategy and document it.
- Stripe webhooks are authoritative for payment state. Browser redirects are UX only and must not mark an order paid.
- Clear cart only after the order has been safely created; define payment-failure behaviour explicitly (retain/release reservation).
- Store managers can access only their assigned store's products and orders. Every relevant query must scope by authenticated manager/store ID.

## 3. API conventions

Use `/api/v1`. JSON response convention:
- Success: `{ "success": true, "data": ..., "meta": ... }`
- Error: `{ "success": false, "error": { "code": "...", "message": "...", "details": ... } }`
Never expose internal stack traces.

Suggested route groups (finalize in backend API contract before implementation):
- `GET /health`
- `GET /api/v1/categories`
- `GET /api/v1/products` with `q`, `category`, `store`, `minPrice`, `maxPrice`, `availability`, `page`, `limit`, `sort`
- `GET /api/v1/products/:id`
- `POST /api/v1/manager/products`, `PATCH /api/v1/manager/products/:id`, `DELETE /api/v1/manager/products/:id`
- `GET /api/v1/manager/products`, `GET /api/v1/manager/orders`, `PATCH /api/v1/manager/orders/:id/status`
- `GET /api/v1/admin/overview`, manager activation, stores, transactions
- `GET/POST/PATCH/DELETE /api/v1/cart` (choose consistent REST shape)
- `POST /api/v1/orders`, `GET /api/v1/orders`, `GET /api/v1/orders/:id`, `PATCH /api/v1/orders/:id/cancel`
- `POST /api/v1/payments/stripe/checkout` or PaymentIntent creation; `POST /api/v1/webhooks/stripe`
- `POST /api/v1/uploads/image`
- `POST /api/v1/assistant/chat`

Document request/response types, auth requirements, pagination and errors in `docs/API-CONTRACT.md`. Frontend and backend must use this contract, not independently guess payloads.

## 4. Security checklist
- Never read `.env`; never put real secrets in prompts, commits, screenshots or logs.
- `.env.example` contains names and dummy placeholders only.
- CORS allowlists exact deployed frontend origin(s); no wildcard with credentials.
- HTTPS in production; secure cookies where applicable; correct proxy/trust-proxy configuration.
- JWT verifies signature, issuer, audience, expiry and intended algorithm; reject `none` and unexpected algorithms.
- Rate-limit authentication, uploads, payment session creation and AI endpoints. Add request size limits.
- Validate Mongo IDs and all request bodies/query parameters.
- Prevent mass assignment: explicitly pick allowed update fields.
- Role and resource ownership checks on every protected route.
- Password policy in the assignment: minimum six characters, at least one uppercase and one lowercase. Prefer stronger server-side policy if compatible, and never store passwords in the application DB when Better Auth owns credentials.
- Stripe webhook signature verification, idempotency and duplicate-event handling.
- Do not trust redirect query params for payment status.
- Upload image MIME/type/size constraints; never accept arbitrary remote URLs as trusted images.
- Gemini API key stays server-side; limit input length and requests; do not expose internal prompts or secrets.
- Avoid returning private customer details to managers unless required for fulfilment.

## 5. Testing strategy
- Backend unit tests: validation, pricing, permission helpers and status transitions.
- Backend integration tests: product CRUD ownership, pagination/filtering, cart, order, Stripe webhook signature/idempotency and role access.
- Frontend: form validation, loading/error/empty states, cart interactions and protected-route flows.
- E2E smoke: registration/login, browse, add to cart, checkout, manager order workflow, admin overview.
- Use Stripe test mode and test cards. Never use live keys during development.
- Test production-like reloads on nested routes and OAuth/payment callbacks.

## 6. Definition of done for every part
A task is complete only when:
1. Acceptance criteria are met.
2. No unrelated files changed.
3. Loading, error and empty states exist where relevant.
4. Authorization is enforced on the backend.
5. Targeted lint/typecheck/tests pass (or failures are reported honestly).
6. Responsive and accessible behaviour is checked for UI work.
7. The user has reviewed the diff and manually tested it.
8. The user creates the suggested commit.

## 7. Fourteen implementation parts

| Part | Scope | Dependency |
|---|---|---|
| 01 | Repository audit, requirements traceability, architecture decisions, API contract | None |
| 02 | Backend TypeScript foundation, Express app, config, Mongo connection, error handling | 01 |
| 03 | Backend auth integration, JWT verification, user sync, role/ownership middleware | 02 |
| 04 | Backend stores, categories, products, search/filter/pagination | 03 |
| 05 | Backend cart, pricing, stock validation and order creation | 04 |
| 06 | Backend Stripe, webhook, payment persistence and order state transitions | 05 |
| 07 | Backend manager/admin/customer APIs and aggregation analytics | 06 |
| 08 | Backend ImgBB upload, Gemini assistant, hardening, tests and deployment readiness | 07 |
| 09 | Frontend audit, design system, shared layout, navbar/footer, error/loading states | 01 |
| 10 | Frontend Better Auth, registration/login, Google, role-aware navigation | 03, 09 |
| 11 | Frontend home, shop, product detail, search/filter/pagination | 04, 09 |
| 12 | Frontend cart, delivery form, checkout and payment return states | 05, 06, 10 |
| 13 | Frontend dashboards, profile, manager/admin workflows and analytics | 07, 10 |
| 14 | Frontend AI assistant, responsive polish, accessibility, E2E, README and deployment | 08, 11–13 |

Backend and frontend can progress in parallel after Part 01, but do not integrate against undocumented assumptions. Use mock fixtures only for isolated UI development; replace them with real API data before declaring features complete.

## 8. Folder structure

### Backend (TypeScript-correct version of requested structure)
```text
server/
├── package.json
├── tsconfig.json
├── .gitignore
├── .env.example
├── README.md
├── docs/
│   └── API-CONTRACT.md
└── src/
    ├── server.ts
    ├── app.ts
    ├── config/
    │   ├── env.ts
    │   └── db.ts
    ├── middleware/
    │   ├── authenticate.ts
    │   ├── verifyToken.ts
    │   ├── verifyAdmin.ts
    │   ├── verifyManager.ts
    │   ├── validateRequest.ts
    │   ├── notFound.ts
    │   └── errorHandler.ts
    ├── modules/
    │   ├── auth/
    │   ├── user/
    │   ├── store/
    │   ├── category/
    │   ├── product/
    │   ├── cart/
    │   ├── order/
    │   ├── payment/
    │   ├── upload/
    │   ├── assistant/
    │   └── analytics/
    ├── utils/
    └── types/
```
Use `server.ts`, not `server.js`, because the backend is TypeScript. Keep the requested modular `model/controller/route` pattern, adding `service.ts` only where business logic deserves its own layer. Do not create empty folders/files in advance.

### Frontend (adapt to existing Next.js App Router structure)
```text
src/
├── app/
│   ├── (public)/
│   ├── (auth)/
│   ├── (customer)/
│   ├── (manager)/
│   ├── (admin)/
│   └── api/                 # Better Auth handlers / minimal BFF if required
├── components/
│   ├── layout/
│   ├── shared/
│   ├── products/
│   ├── cart/
│   └── ui/                  # existing Shadcn components
├── features/
│   ├── auth/
│   ├── products/
│   ├── cart/
│   ├── orders/
│   ├── dashboard/
│   └── assistant/
├── lib/
│   ├── auth/
│   ├── api/
│   ├── validations/
│   └── utils/
└── types/
```
Do not move the current app into this structure if it already has a sensible layout; adapt rather than churn.


## 9. Explicitly deferred optional work
Do not implement wishlist, coupons or reviews until the mandatory and challenge requirements are complete and tested.
