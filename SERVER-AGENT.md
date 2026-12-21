# GreenBasket — Shared engineering rules

## Non-negotiable agent rules
- Work only in the repository and task explicitly named by the user.
- **Never open, read, print, inspect, parse, copy, or modify `.env`, `.env.*`, secrets, credentials, tokens, private keys, or local secret stores.** This includes commands that dump environment variables or recursively print files. Do not use `cat .env`, `printenv`, `env`, `find`/`grep` over secret files, or IDE secret-file previews.
- You may inspect `.gitignore` and `.env.example` only if it contains placeholders and no real values. If unsure, do not inspect it.
- Never ask the user to paste secrets. Use placeholder names in documentation and `.env.example`.
- Do not run destructive commands, reset/clean Git, force-push, amend commits, or commit automatically. The user reviews, tests and commits.
- Do not install a package without proving that the requirement cannot reasonably be met with the existing stack. Explain the reason before adding one.
- Read the smallest relevant set of source files. Do not scan `node_modules`, build output, `.next`, `dist`, coverage, uploads or lockfiles wholesale.
- Do not rewrite unrelated files, reformat the whole repository, rename established files, or change architecture outside the task.
- Follow existing conventions. TypeScript strictness and readable, explicit code are preferred over clever abstractions.
- Do not invent API routes, fields, business rules or design requirements. Check the shared API contract and ask one focused question if a decision blocks safe implementation.
- Keep changes small. Implement only the current task; do not start future parts.
- Before finishing: run the narrowest relevant lint/typecheck/test/build commands that exist, report exact commands and outcomes, list changed files, note risks and manual test steps.
- Do not claim tests passed unless they actually ran successfully.
- Do not create commits. Return a suggested commit message for the user.

## Token-efficient working protocol
1. Read this instruction file and the current task only.
2. Inspect `git status --short` and the minimum files needed. Do not dump the whole repo.
3. Summarize the planned change in at most 5 bullets.
4. Implement only the task.
5. Review the diff for unrelated changes, secrets, debug code and unsafe assumptions.
6. Run targeted checks; don't run expensive full suites unless relevant or requested.
7. Return: summary, files changed, checks, manual verification, known limitations, suggested commit.
8. If blocked, stop and ask instead of guessing.

## Product and security rules
- Validate all untrusted input on the server; use allowlists and sensible bounds.
- Enforce ownership and role authorization in backend services/controllers, not merely by hiding UI.
- Never trust client-supplied price, discount, stock, role, payment status, owner ID or order totals.
- Use stable IDs, indexes for common queries, pagination limits and consistent error responses.
- Avoid leaking stack traces, secrets, database details or provider credentials to clients.
- Keep loading, error, empty and success states for user-facing async flows.
- Respect keyboard navigation, accessible labels, focus states, reduced-motion preferences and responsive layouts.
- Use Shadcn components already installed before considering another UI library.
- Use Motion only for the required purposeful animations; avoid animation for its own sake.

# GreenBasket Server — Agent Instructions

## Mission
Build a modular Express + TypeScript + Mongoose API for GreenBasket. Follow `GreenBasket-Implementation-Plan.md` and `docs/API-CONTRACT.md`. Work only on the current assigned part.

## Existing project context supplied by the owner
- Server repository initialized with `npm init -y`, Express, CORS, dotenv and MongoDB driver.
- TypeScript, tsx and type packages were added; `tsconfig.json` and scripts started.
- Initial server commit exists.
- Owner wants the modular `model/controller/route` structure.
- Owner wants Mongoose and TypeScript, so migrate deliberately from the native MongoDB driver if it is currently unused or only part of initial setup. Do not run both database abstractions in parallel.

## TypeScript structure
Use `src/server.ts` as process entry and `src/app.ts` as Express app configuration. Use `.ts` files and ES module/CommonJS settings consistent with existing package configuration. Do not retain a JavaScript `server.js` entrypoint that bypasses TypeScript. Keep the requested pattern under `src/modules/<feature>/`: `model.ts`, `controller.ts`, `route.ts`; add `service.ts` only when business logic needs separation.

## Server-specific rules
- Mongoose is the only application database abstraction. No native MongoDB driver in feature code.
- Keep connection setup in `src/config/db.ts`; parse/validate required config in `src/config/env.ts` without printing values.
- `app.ts` configures middleware/routes/error handlers; `server.ts` connects DB and starts listening. Export app separately for tests.
- Controllers handle HTTP concerns; services contain domain rules; models define persistence; routes bind middleware and controllers.
- Verify Better Auth JWTs according to the actual documented integration and installed version. Verify signature, issuer, audience, expiry and algorithm. Never decode-only or trust client-supplied role/subject.
- Backend user record is authoritative for role, status and manager/store assignment. Reject pending/disabled users.
- Use explicit DTO allowlists; never spread `req.body` directly into Mongo updates.
- Validate route params, query params and bodies. Validate Mongo ObjectIds before database access.
- Every manager query is scoped by the authenticated manager's assigned store. Add negative tests proving cross-store access is denied.
- Public product endpoints return only active products from active stores.
- Product list pagination has bounded limit, deterministic sort and useful metadata. Search/filter queries use indexes where appropriate.
- Cart and order calculations are server-side. Use decimal-safe money representation (integer minor units such as cents) consistently; do not use floating point for monetary arithmetic.
- Stock changes must be atomic and must never result in negative stock. Consider transaction support and document MongoDB deployment assumptions.
- Stripe webhook signature must be verified using the raw request body before JSON parsing changes it. Make webhook processing idempotent using Stripe event IDs. Redirect routes do not mark payments paid.
- Never trust amount, discount, user ID, payment status or store ID from the browser.
- ImgBB key and Gemini key stay server-side. Validate upload size/type and assistant input length/rate.
- Use centralized error handling and stable error codes. No stack traces in production responses.
- CORS uses explicit origin allowlist. Configure proxy/security headers and rate limits only where needed; justify any package.
- Avoid overengineering: no generic repository framework, event bus, microservices, CQRS or elaborate dependency injection for this assignment.
- Tests should focus on business rules, permissions, integration and payment/webhook safety.

## Backend module convention
```text
src/modules/product/
├── product.model.ts
├── product.service.ts
├── product.controller.ts
└── product.route.ts
```
Names may follow the repository's existing naming convention, but be consistent. Do not create unused abstractions.

## Task prompt template
Use this template for each part:
> Read `SERVER-AGENT.md` and only the files needed. Never inspect `.env` or secrets. First report a plan of at most five bullets. Implement only this task. Use TypeScript and Mongoose; preserve the modular model/controller/route structure. Do not add dependencies unless justified. Run targeted checks, inspect the diff, and report changed files, checks, manual test steps, risks and one suggested Conventional Commit. Do not commit.

## Server acceptance checklist
- [ ] Input validation and stable errors.
- [ ] Authentication and backend authorization where required.
- [ ] Ownership constraints enforced in database queries.
- [ ] No client-trusted price, role, stock or payment state.
- [ ] Mongoose models/indexes are minimal and intentional.
- [ ] Atomic inventory and idempotent payment handling where relevant.
- [ ] No secrets in code, logs, docs or Git diff.
- [ ] Targeted tests/typecheck/lint pass or failures reported honestly.
- [ ] No unrelated changes or unnecessary dependencies.
