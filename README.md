# Bechedaw — Server

REST API for **Bechedaw.com**, a community buy-and-sell marketplace for pre-owned goods in Bangladesh.

Node ESM + **Express 5** + the official **MongoDB driver** (no Mongoose) + **JWT verification over JWKS** (`jose`) + **Stripe / SSLCommerz** behind one adapter + a **grounded Gemini assistant**.

**Purpose:** power the Bechedaw.com pre-owned goods community marketplace with modular REST APIs, BetterAuth JWT (JWKS) verification and three-role RBAC, moderated listings and seller approvals, server-verified Stripe/SSLCommerz payments, MongoDB aggregation analytics, notifications, PDF receipts and a grounded AI shopping assistant.

- **Live site URL (reference):** https://bechedaw.vercel.app/ · **Local API URL:** http://localhost:8000 (`GET /` health check)
- **GitHub repositories:** Server https://github.com/zamanic/bechedaw-server · Client https://github.com/zamanic/bechedaw-client

## Key features

- Modular MVC structure (`server.js` entry, `src/app.js`, `src/module/<name>/{model,controller,route}.js`) with ESLint 9 clean.
- BetterAuth `users` collection with roles `admin | user | seller`, `sellerStatus` tracking and `sellerApplications` approval workflow.
- Listing moderation (`pending → active/rejected`), featured listings, advanced MongoDB search/filter/sort/pagination.
- Stripe Checkout + `/payments/checkout-verify` idempotent verification (`integration_identifier: "ph0011"`), SSLCommerz callbacks, unique `transactionId` and partial unique indexes preventing duplicate payments.
- Delivered-order-only one-per-order reviews, wishlist with price-drop alerts, in-app notifications + optional SMTP email, PDF receipts (`pdfkit`), grounded Gemini assistant (`/api/ai/assistant`), and full aggregation pipelines (`$match`, `$group`, `$project`, `$lookup`, `$sort`).

---

## Tech stack

| Area | Choice |
| --- | --- |
| Runtime | Node.js 20+ (ESM, top-level `await`) |
| HTTP | Express 5 |
| Database | MongoDB Atlas (official `mongodb` driver) |
| Auth | BetterAuth JWTs verified server-side via `${CLIENT_URL}/api/auth/jwks` |
| Payments | `stripe` + `sslcommerz-lts`, selected by `PAYMENT_PROVIDER` |
| AI | `@google/genai` (server-only key, grounded on live listings) |
| Receipts | `pdfkit` |
| Email | `nodemailer` (optional, no-op when unconfigured) |

---

## Local setup

```bash
npm install
cp .env.example .env     # then fill in MONGODB_URI, STRIPE_SECRET_KEY, ...
npm run seed             # 6 categories, 27 listings, 9 accounts, orders, reviews
npm run dev              # nodemon server.js  → http://localhost:8000
# or
npm start                # node server.js
```

The server boots only after `await connectDB()` and `ensureIndexes()` succeed, so a bad `MONGODB_URI` fails loudly and immediately.

`GET http://localhost:8000/` returns `{ ok: true, service: "bechedaw-api" }` — a one-line health check.

### Environment

See [.env.example](./.env.example). All of it is required except the optional email block:

- `MONGODB_URI`, `DB_NAME=bechedaw`
- `CLIENT_URL` (CORS allow-list **and** the JWT issuer/audience — it must be the public origin of the client that issues the tokens; when it is `http://localhost:3000` the server verifies keys from the shared `jwks` collection instead of fetching the unreachable localhost JWKS)
- `PAYMENT_PROVIDER=stripe|sslcommerz`, with that provider's keys
- `GEMINI_API_KEY` (optional — the assistant reports `503 NOT_CONFIGURED` without it)
- `ALLOW_TEST_PAYMENTS` — dev only; enables `POST /api/payments/mark-paid`

---

## npm packages used

| Package | Purpose |
| --- | --- |
| `express`, `cors`, `dotenv` | Express 5 HTTP server, CORS allow-list and `.env` configuration. |
| `mongodb` | Official MongoDB driver (pooled `MongoClient`, aggregation pipelines, indexes). |
| `jose` | `createRemoteJWKSet` + `jwtVerify` against the client's BetterAuth `/api/auth/jwks`. |
| `stripe`, `sslcommerz-lts` | Stripe Checkout/refunds/webhooks and SSLCommerz sandbox payments. |
| `@google/genai` | Google Gemini AI assistant (key stored only in backend `GEMINI_API_KEY`). |
| `pdfkit` | PDF invoice/receipt generation (lazily imported via its ESM entry so it works on Vercel's Node runtime). |
| `nodemailer` | Optional transactional email notifications (no-op when SMTP unset). |
| `eslint`, `@eslint/js`, `eslint-plugin-import`, `globals` (dev) | Flat ESLint 9 configuration (`npm run lint`). |
| `nodemon` (dev) | `npm run dev` watch mode (`nodemon server.js`). |

## API surface

All routes live under `/api`. Errors always use one envelope:

```json
{ "code": "VALIDATION", "message": "Title must be between 4 and 120 characters." }
```

Status codes: `400` bad input · `401` missing/expired token · `403` wrong role or owner · `404` bad id · `409` conflict · `500` server · `502` upstream · `503` not configured.

List endpoints return

```json
{ "data": [], "pagination": { "page": 1, "pageSize": 12, "totalItems": 27, "totalPages": 3, "hasNext": true } }
```

| Group | Endpoints |
| --- | --- |
| Health | `GET /`, `GET /api` |
| Users | `GET/PATCH /api/users/me`, `GET /api/users/wishlist`, `POST/DELETE /api/users/wishlist/:listingId`, `GET /api/users/sellers/:id` |
| Categories | `GET /api/categories`, `GET /api/categories/:id`, `POST/PATCH/DELETE /api/categories` (admin) |
| Listings | `GET /api/listings` (search · filter · sort · paginate), `GET /api/listings/:id`, `GET /api/listings/seller/me`, `POST /api/listings`, `PATCH/DELETE /api/listings/:id`, `PATCH /api/listings/:id/approve`, `PATCH /api/listings/:id/feature` |
| Orders | `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `PATCH /api/orders/:id/ship`, `PATCH /api/orders/:id/deliver`, `PATCH /api/orders/:id/cancel`, `POST /api/orders/:id/refund` |
| Payments | `POST /api/payments/checkout`, `POST /api/payments/stripe/confirm`, `GET /api/payments/verify`, `POST /api/payments/webhook`, `POST /api/payments/sslcommerz/{success,fail,cancel,ipn}`, `GET /api/payments/history`, `GET /api/payments/:orderId/receipt` |
| Reviews | `POST /api/reviews`, `GET /api/reviews/listing/:listingId`, `GET /api/reviews/me`, `DELETE /api/reviews/:id` |
| Seller applications | `POST /api/seller-applications`, `GET /api/seller-applications/me`, `GET /api/seller-applications` (admin), `PATCH /api/seller-applications/:id` (admin) |
| Notifications | `GET /api/notifications`, `POST /api/notifications/read-all`, `PATCH /api/notifications/:id/read`, `DELETE /api/notifications/:id` |
| Analytics | `GET /api/analytics/admin`, `GET /api/analytics/seller`, `GET /api/analytics/user` |
| Admin | `GET /api/admin/users`, `GET /api/admin/users/:id`, `PATCH /api/admin/users/:id/ban`, `PATCH /api/admin/users/:id/promote`, `GET /api/admin/orders`, `GET /api/admin/reviews`, `DELETE /api/admin/reviews/:id` |
| Assistant | `GET /api/ai/status`, `POST /api/ai/assistant` |

---

## The four challenges, server-side

1. **Grounded AI assistant** — `lib/gemini.js` + `routes/aiRoutes.js`. Server-side intent extraction builds one Mongo query; only those listings are passed to Gemini, which is instructed to never invent inventory. Missing key → `503 NOT_CONFIGURED`.
2. **Search, filter, sort, pagination in the database** — `routes/listingRoutes.js`. Regex search across title/description/tags, category/price/condition/location/featured filters, a whitelisted sort map and `skip`/`limit`. The 27 seeded listings span multiple pages.
3. **JWT + JWKS + RBAC** — `middleware/verifyToken.js`. One reusable middleware verifies the token against the client's JWKS (falling back to the BetterAuth public keys stored in the shared `jwks` collection when the remote JWKS is unreachable, e.g. a Vercel function calling a localhost client), then re-reads `role`, `sellerStatus` and `isBanned` from Mongo so a revoked account stops working immediately. `verifyRole`, `verifyApprovedSeller` and `verifyAdmin` build on it.
4. **MongoDB aggregation analytics** — `routes/analyticsRoutes.js`. `$facet`, `$group`, `$project`, `$sort` and `$lookup`-backed category breakdowns power all three dashboards.

---

## Business invariants enforced here

- Prices, statuses, ids and amounts are always written from the database, never from the request body.
- Orders can only buy `active` listings, and a seller cannot buy their own listing.
- Only approved sellers can create listings; every new or edited listing re-enters `pending` moderation.
- Payment state changes only after server-side verification (webhook / `validate` call), and the paid write is **idempotent**.
- A listing with in-flight paid orders has a locked price and is soft-deleted rather than removed.
- A category with live listings cannot be deleted (`409`).
- Reviews are one-per-order and only from the buyer of a delivered order.

---

## Seeded accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@bechedaw.com` | `Admin123` |
| Seller (approved) | `seller@bechedaw.com` | `Seller123` |
| Seller (pending) | `pending@bechedaw.com` | `Seller123` |
| Buyer | `buyer@bechedaw.com` | `Buyer123` |

Also seeded: `rima@bechedaw.com`, `sakib@bechedaw.com` (approved sellers), `maya@bechedaw.com`, `arif@bechedaw.com`, `rumi@bechedaw.com` (buyers).

---

## Deploy (Vercel)

`api/entry.js` is the Vercel serverless entry (it re-exports the same Express app from `src/app.js`), and `vercel.json` rewrites every request to it and bundles `pdfkit` via `functions.includeFiles`. `server.js` stays the root entry for local development (`node server.js`) and skips `app.listen()` when `VERCEL` is set. Set every variable from `.env.example` in the project settings for the **Production** environment, with `CLIENT_URL` pointing at the deployed client origin (it is also the JWT issuer/audience, so it must match exactly). If the client is still only running on localhost, keep `CLIENT_URL=http://localhost:3000`: protected endpoints still work because `verifyToken` falls back to the BetterAuth keys in the shared `jwks` collection, while public endpoints need only MongoDB. Deploy with `vercel --prod`.

---

## Additional features (beyond Assignment-10)

See the **client** README's *“Additional features (beyond Assignment-10)”* section for the full list. In this server that covers: the event/notification feed, the seller storefront endpoint, the compare-ready listing projection, price-drop alerts, the PDF receipt, and optional email delivery.
