# Tomato Live Backend

Backend service for **Tomato Live**, built for the AccioJob India AI Open Round 2 challenge.

## Current Status

All backend modules are implemented in TypeScript (strict mode) and verified against automated unit and mocked-integration tests (**14 test suites, 86 tests passed**):

- **Authentication & RBAC:** Registration, login, `GET /api/auth/me`, bcrypt hashing, JWT auth middleware, `requireRole`, public `ADMIN` signup blocked.
- **Order Management & Idempotency:** Strict state machine (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, controlled `CANCELLED`), `Idempotency-Key` uniqueness, optimistic conditional updates, pagination, and status filtering.
- **Rider Location Tracking:** PostgreSQL + PostGIS (`geography(Point, 4326)` + `GiST` index) and Redis GEO (`60s` metadata TTL, automatic PostGIS fallback, `60s` offline detection monitor).
- **Asynchronous Dispatch Engine:** BullMQ `order-dispatch` queue, transactional `outbox_events` table, partial unique indexes, `SELECT ... FOR UPDATE`, atomic capacity checks/updates, 30-second delayed offer timeouts, and late-acceptance rejection (`409`).
- **Real-Time Tracking & ETA:** JWT-authenticated Socket.IO server with authorized order rooms, reconnection snapshots (`order:tracking:snapshot`), and Haversine straight-line ETA estimation (`GET /api/orders/:id/tracking`).
- **Secure Payment Webhook:** `POST /api/payments/webhook` with raw-body HMAC-SHA256 verification (`crypto.timingSafeEqual`), timestamp tolerance, replay protection, and atomic transactions.
- **Database-Grounded Customer Support:** `POST /api/support/ask` retrieving real DB/Redis state, classifying delay reasons, and responding honestly via `rule_based_fallback`.
- **Bonus Features & Simulator:** Batch delivery eligibility service, surge-aware priority weighting, rate limiting (allows 5s rider updates), and `npm run simulate:dispatch` simulator script (with 7 automated PostgreSQL correctness checks).

> **Pending Verification:** Live PostgreSQL/PostGIS and Redis integration verification is pending (local `docker-compose.yml` is configured and ready to start). The dispatch performance simulator has not yet been executed against a live database, and the service has not yet been deployed to a hosting platform.

## Technology Stack

- **Runtime & Language:** Node.js, TypeScript
- **HTTP Framework:** Express.js
- **Database:** PostgreSQL + PostGIS via Prisma ORM
- **Cache & Queues:** Redis + BullMQ
- **Realtime:** Socket.IO
- **Auth & Security:** JWT + bcrypt
- **Validation:** Zod
- **Testing:** Jest + Supertest

## Project Structure

```text
src/
  config/         # Env config, Prisma client, Redis client
  controllers/    # Request handlers
  routes/         # Express route definitions
  services/       # Business logic
  middleware/     # Express middleware (including error handling)
  validators/     # Request schema validators (Zod)
  utils/          # Shared helpers and error classes
  types/          # Shared TypeScript types
  jobs/           # Background job processors
  queues/         # BullMQ queue definitions
  sockets/        # Socket.IO handlers
  app.ts          # Express application setup
  server.ts       # HTTP server bootstrap
prisma/
  schema.prisma   # Prisma data models and enums
  migrations/     # SQL migrations (including PostGIS extension & GIST index)
tests/
  unit/           # Unit tests
  integration/    # Integration tests
```

## Database Setup

### 1. PostgreSQL + PostGIS

Install PostgreSQL (14+) with the **PostGIS** extension installed.

- **Windows:** Install PostgreSQL via the official installer, then install PostGIS using **Stack Builder** (included with PostgreSQL).
- **macOS (Homebrew):**
  ```bash
  brew install postgresql postgis
  brew services start postgresql
  ```
- **Ubuntu/Debian:**
  ```bash
  sudo apt-get install postgresql postgis postgresql-16-postgis-3
  ```
- **Docker (recommended for quick local setup):**
  ```bash
  docker run -d --name tomato-postgres \
    -e POSTGRES_USER=tomato \
    -e POSTGRES_PASSWORD=your_password \
    -e POSTGRES_DB=tomato_live \
    -p 5432:5432 \
    postgis/postgis:16-3.4
  ```

Enable PostGIS (also handled automatically by the initial migration):

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
```

### 2. Redis

Install Redis (7+) or run it with Docker:

```bash
docker run -d --name tomato-redis -p 6379:6379 redis:7-alpine
```

### 3. Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```env
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/tomato_live?schema=public
REDIS_URL=redis://localhost:6379
```

## Getting Started

1. Install dependencies:
   ```bash
   npm install
   ```
2. Validate Prisma schema and generate Prisma Client:
   ```bash
   npm run prisma:validate
   npm run prisma:generate
   ```
3. Run database migrations (once PostgreSQL + PostGIS is running and `DATABASE_URL` is set):
   ```bash
   npm run prisma:migrate:deploy
   ```
4. Build the project:
   ```bash
   npm run build
   ```
5. Start in development mode:
   ```bash
   npm run dev
   ```
6. Run tests:
   ```bash
   npm test
   ```

## Prisma & Migration Commands

| Command | Purpose |
| --- | --- |
| `npm run prisma:validate` | Validate `prisma/schema.prisma` |
| `npm run prisma:generate` | Generate `@prisma/client` types and runtime |
| `npm run prisma:migrate:dev` | Create and apply migrations in development |
| `npm run prisma:migrate:deploy` | Apply existing migrations (CI/production/first run) |
| `npm run prisma:studio` | Open Prisma Studio to inspect tables |

## Available Endpoints

- `GET /health` — Returns service health status, uptime, and timestamp.
- `POST /api/auth/register` — Register a new user (`CUSTOMER`, `RESTAURANT`, or `RIDER`).
- `POST /api/auth/login` — Authenticate with email/password and receive a signed JWT.
- `GET /api/auth/me` — Return the authenticated user's profile (requires Bearer token).
- `POST /api/orders` — Create a new order (`CUSTOMER` only, requires `Idempotency-Key` header).
- `GET /api/orders` — List orders scoped to the authenticated user (supports `page`, `limit`, `status`).
- `GET /api/orders/:id` — Get details of a single authorized order (includes restaurant & payment summary).
- `GET /api/orders/:id/tracking` — Retrieve live order tracking snapshot, rider coordinates, staleness, and ETA.
- `PATCH /api/orders/:id/status` — Transition an order through the strict state machine.
- `POST /api/orders/:id/cancel` — Cancel an order while `PLACED` or `ACCEPTED`.
- `POST /api/riders/location` — Update authenticated rider's live location (`RIDER` only).
- `GET /api/riders/location/:riderId` — Retrieve permitted rider location and freshness status.
- `GET /api/riders/nearby` — Find nearby online, available, non-stale riders (`ADMIN`, `RESTAURANT`).
- `POST /api/dispatch/:orderId/accept` — Accept the active dispatch offer (`RIDER` only).
- `POST /api/dispatch/:orderId/reject` — Reject the active dispatch offer and trigger next rider lookup (`RIDER` only).
- `GET /api/dispatch/:orderId/status` — Retrieve dispatch progress and offer history (authorized users).
- `POST /api/payments/webhook` — HMAC-SHA256 verified payment provider webhook (raw JSON body).
- `POST /api/support/ask` — Authenticated `CUSTOMER` support endpoint backed by real order data (`rule_based_fallback`).

## Dispatch Engine API

When a restaurant transitions an order to `READY`, an `outbox_events` record is written in the same PostgreSQL transaction and a BullMQ dispatch job is enqueued asynchronously (the API never blocks on rider search).

- **Selection:** Nearest online, available, non-stale (`<60s`), under-capacity rider by straight-line geographical distance (Redis GEO with PostGIS `ST_DWithin` fallback).
- **Timeout:** Offers expire after **30 seconds** via BullMQ delayed jobs (`offer-timeout-<offerId>`).
- **Late acceptance:** Accepting after expiry returns `409 Conflict` and marks the offer `EXPIRED`.
- **Realtime:** Socket.IO authenticates via JWT and emits `dispatch:offer`, `dispatch:progress`, `dispatch:assigned`, and `dispatch:failed` exclusively to user-specific rooms (`user:<userId>`).

## Real-Time Order Tracking & Socket.IO

### Connection & Authentication

Pass a valid JWT in the Socket.IO handshake:

```js
const socket = io('http://localhost:3000', {
  auth: { token: '<jwt_token>' },
});
```

### Subscribing to an Order (with Reconnection Snapshot)

```js
socket.emit('order:subscribe', { orderId: '<uuid>' }, (ack) => {
  // ack = { ok: true, snapshot } or { ok: false, error }
});
```

Unauthorized subscriptions are rejected and never join `order:<orderId>`. Upon subscribing or reconnecting, the server emits `order:tracking:snapshot` with the latest state from PostgreSQL/Redis.

### Real-Time Events

| Event | Room | Payload Fields |
| --- | --- | --- |
| `rider:location` | `order:<orderId>` | `orderId`, `latitude`, `longitude`, `timestamp` |
| `order:status` | `order:<orderId>`, `user:<customerId>` | `orderId`, `status`, `updatedAt` |
| `order:eta` | `order:<orderId>` | `orderId`, `estimatedMinutes`, `estimatedArrivalAt`, `distanceKm`, `distanceType`, `speedKmh`, `prepBufferMinutes` |
| `dispatch:offer` | `user:<riderUserId>` | `offerId`, `orderId`, `restaurantName`, `straightLineDistanceKm`, `expiresAt` |
| `dispatch:assigned` | `user:<customerId>`, `user:<riderUserId>` | `orderId`, `riderId`/`offerId`, `assignedAt` |
| `dispatch:failed` | `user:<customerId>` | `orderId`, `status`, `attempt`, `distanceType` |

### ETA Formula & Limitations

ETA uses the Haversine **straight-line geographical distance** (not road-network distance) divided by `ETA_AVG_SPEED_KMH` (default `25` km/h), plus a status-based preparation buffer (`ETA_PREP_BUFFER_MINUTES`, default `10` min for `PLACED`/`ACCEPTED`, `3` min for `READY`, `0` min for `PICKED_UP`) and a 2-minute handover buffer.

### `GET /api/orders/:id/tracking`

Accessible to the owning `CUSTOMER`, owning `RESTAURANT`, assigned `RIDER`, or `ADMIN`. Returns `orderId`, `status`, `trackingAvailable`, `riderLocation`, `eta`, and `updatedAt`.

## Payment Webhook (`POST /api/payments/webhook`)

Expects a **raw JSON** body and an `X-Signature` header formatted as:

```http
X-Signature: t=<unix_timestamp>,v1=<hex_hmac_sha256>
```

Signature is computed over `<timestamp>.<raw_request_body>` using `PAYMENT_WEBHOOK_SECRET` (set in `.env`, never hardcoded or committed). Verification uses `crypto.timingSafeEqual`, rejects timestamps outside `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` (default `300` s), validates that `data.amount` matches `order.total`, and handles duplicate `id` (`providerEventId`) replays idempotently via PostgreSQL `UNIQUE (provider_event_id)`.

Example local test (replace values with a real order UUID, matching amount, and your local `PAYMENT_WEBHOOK_SECRET`):

```bash
BODY='{"id":"evt_123","type":"payment.succeeded","data":{"order_id":"<order_uuid>","amount":500}}'
TS=$(date +%s)
SIG=$(printf "%s.%s" "$TS" "$BODY" | openssl dgst -sha256 -hmac "$PAYMENT_WEBHOOK_SECRET" | awk '{print $2}')
curl -X POST http://localhost:3000/api/payments/webhook \
  -H "Content-Type: application/json" \
  -H "X-Signature: t=$TS,v1=$SIG" \
  -d "$BODY"
```

## Customer Support (`POST /api/support/ask`)

Requires `Authorization: Bearer <jwt_token>` with role `CUSTOMER`. Body accepts `{ "question": "...", "orderId": "<optional_uuid>" }`. Uses `req.user.id` strictly (client-supplied `customerId` is rejected), reads real order/payment/dispatch/location records from PostgreSQL + Redis, classifies delay reasons (`RESTAURANT_PREPARATION_DELAY`, `RIDER_ASSIGNMENT_DELAY`, `RIDER_MOVEMENT_DELAY`, `UNKNOWN_DELAY`, `NONE`), and responds via `rule_based_fallback` without inventing missing or stale data.

## Bonus Features

- **Batch Delivery (`src/services/batchDelivery.service.ts`):** Configurable via `BATCH_DELIVERY_ENABLED` (`true`), `BATCH_MAX_ORDERS_PER_RIDER` (`2`), and `BATCH_MAX_DETOUR_KM` (`2.5`). Ensures compatible `READY` status, unassigned candidate, rider capacity, and nearby pickup/dropoff straight-line distances.
- **Surge-Aware Priority (`src/services/surge.service.ts`):** Configurable via `SURGE_ENABLED` (`true`) and `SURGE_MAX_MULTIPLIER` (`2.0`). Computes `min(maxMultiplier, 1 + (ratio - 1) * 0.25)` when `demand > supply`. Affects ranking among already-eligible riders only.
- **Rate Limiting (`src/middleware/rateLimit.middleware.ts`):** Returns HTTP `429` with standard error JSON and `Retry-After` headers. Limits: auth `30 / 15m`, order create `30 / 1m`, rider location `30 / 1m` (comfortably allows 5-second updates = `12 / 1m`), support `20 / 1m`.

## Dispatch Performance Simulator

Once PostgreSQL + PostGIS (migrations `0001`–`0003` applied) and Redis are running and configured in `.env`:

```bash
npm run simulate:dispatch
```

Optional environment overrides: `SIM_RIDERS=100`, `SIM_ORDERS=300`, `SIM_DURATION_SECONDS=120`, `SIM_ACCEPT_RATE=0.75`, `SIM_REJECT_RATE=0.15`, `SIM_FAST_MODE=true`.

The simulator uses the actual backend dispatch services (`updateRiderLocation`, `processDispatchOrder`, `acceptDispatchOffer`, `rejectDispatchOffer`, `handleOfferTimeout`) and runs 7 automated PostgreSQL correctness checks afterward (duplicate assignments, capacity violations, stale/offline assignments, late acceptances, duplicate active offers, and latency metrics: avg/p95 dispatch time and avg queue processing time).

## Environment Variable Reference

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | Runtime environment |
| `PORT` | No | `3000` | HTTP server port (set automatically by hosting platforms) |
| `DATABASE_URL` | Yes | — | PostgreSQL + PostGIS connection string |
| `REDIS_URL` | Yes | — | Redis connection string (GEO cache + BullMQ) |
| `JWT_SECRET` | Yes | — | Secret key for signing/verifying JWTs |
| `JWT_EXPIRES_IN` | No | `1d` | JWT expiration window |
| `PAYMENT_WEBHOOK_SECRET` | Yes | — | HMAC-SHA256 secret for `POST /api/payments/webhook` |
| `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` | No | `300` | Max clock skew / replay window for webhook timestamps |
| `DISPATCH_RADIUS_KM` | No | `5` | Search radius for rider dispatch |
| `DISPATCH_OFFER_TIMEOUT_MS` | No | `30000` | Offer acceptance timeout (ms) |
| `DISPATCH_MAX_NO_RIDER_RETRIES` | No | `3` | Retry rounds when no eligible rider is found |
| `ETA_AVG_SPEED_KMH` | No | `25` | Straight-line ETA speed estimate |
| `ETA_PREP_BUFFER_MINUTES` | No | `10` | Prep buffer for `PLACED`/`ACCEPTED` orders |
| `BATCH_DELIVERY_ENABLED` | No | `true` | Enable/disable batch delivery eligibility |
| `BATCH_MAX_ORDERS_PER_RIDER` | No | `2` | Max orders per rider for batching |
| `BATCH_MAX_DETOUR_KM` | No | `2.5` | Max pickup/dropoff detour for batching |
| `SURGE_ENABLED` | No | `true` | Enable/disable surge priority multiplier |
| `SURGE_MAX_MULTIPLIER` | No | `2.0` | Upper cap on surge multiplier |
| `CORS_ORIGIN` | No | `*` | Allowed CORS origin |

## Deployment Instructions (Node.js Hosting)

1. Provision a **PostgreSQL 14+ database with PostGIS enabled** and a **Redis 7+ instance**.
2. Set all required environment variables from `.env.example` in your hosting platform (Railway, Render, Fly.io, etc.). Never commit `.env` or secrets.
3. Build command:
   ```bash
   npm install && npm run prisma:generate && npm run build
   ```
4. Release / migration command:
   ```bash
   npm run prisma:migrate:deploy
   ```
5. Start command:
   ```bash
   npm start
   ```
6. Configure health checks on `GET /health` (liveness) or `GET /health?deep=true` (readiness verifying PostgreSQL + Redis).

## Known Limitations

- In-memory rate limiter is suitable for single-instance deployment; replace with a Redis-backed limiter for horizontal scaling.
- ETA uses Haversine straight-line distance (not live road routing).
- Support endpoint uses `rule_based_fallback` over real database records when no external LLM provider is configured.
- In the build sandbox where this repository was assembled, live PostgreSQL + PostGIS and Redis instances were not available; migrations `0001`–`0003`, live multi-connection concurrency tests, and `npm run simulate:dispatch` must be run against live services during staging/deployment.

## AI Usage Disclosure

This backend was developed iteratively with an AI coding assistant (Google Antigravity) across structured engineering phases: project bootstrap, Prisma/PostGIS schema design, JWT/bcrypt authentication, order state machine, PostGIS/Redis GEO location tracking, BullMQ asynchronous dispatch, Socket.IO real-time tracking & ETA, HMAC-SHA256 payment webhook & rule-based customer support, bonus dispatch utilities, and performance simulator scaffolding. All generated code compiles under TypeScript strict mode and is covered by automated Jest tests.

## Rider Location API

All `/api/riders` endpoints require `Authorization: Bearer <jwt_token>`. Riders should submit location updates approximately every **5 seconds**. Riders with no update for **60 seconds** are treated as offline/stale and excluded from nearby searches.

### `POST /api/riders/location`

Required role: `RIDER` (rider identity is derived strictly from the JWT; `riderId` in the body is rejected).

Request:
```json
{
  "latitude": 12.9716,
  "longitude": 77.5946
}
```

Response (`200 OK`):
```json
{
  "status": "ok",
  "location": {
    "riderId": "uuid",
    "latitude": 12.9716,
    "longitude": 77.5946,
    "lastLocationUpdate": "2026-01-01T00:00:00.000Z",
    "isOnline": true,
    "cacheSynced": true
  }
}
```

### `GET /api/riders/nearby?latitude=12.9716&longitude=77.5946&radius=5`

Required role: `ADMIN` or `RESTAURANT`. Default radius: `5` km; maximum radius: `25` km.

### `GET /api/riders/location/:riderId`

Allowed for `ADMIN`, the owning `RIDER`, or a `CUSTOMER`/`RESTAURANT` linked to an active order assigned to that rider.

## Order Management API

All `/api/orders` endpoints require `Authorization: Bearer <jwt_token>`.

### `POST /api/orders`

Required role: `CUSTOMER`  
Required header: `Idempotency-Key: <unique-key>`

Request:
```json
{
  "restaurantId": "uuid",
  "deliveryAddress": "221B MG Road, Bengaluru",
  "deliveryLatitude": 12.9716,
  "deliveryLongitude": 77.5946,
  "total": 450.5
}
```

Response (`201 Created`, or `200 OK` on repeated idempotent request):
```json
{
  "status": "ok",
  "order": {
    "id": "uuid",
    "status": "PLACED",
    "total": "450.5",
    "restaurantId": "uuid",
    "deliveryAddress": "221B MG Road, Bengaluru",
    "deliveryLatitude": 12.9716,
    "deliveryLongitude": 77.5946,
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

### `PATCH /api/orders/:id/status`

Request:
```json
{
  "status": "ACCEPTED"
}
```

Allowed transitions: `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. Cancellation (`→ CANCELLED`) is allowed only from `PLACED` or `ACCEPTED`. Illegal transitions return `409 Conflict`.

## Authentication API

### Available User Roles

| Role | Self-Registration |
| --- | --- |
| `CUSTOMER` | Allowed |
| `RESTAURANT` | Allowed |
| `RIDER` | Allowed |
| `ADMIN` | **Disallowed** on public registration |

### Authorization Header Format

Protected routes expect a Bearer JWT in the `Authorization` header:

```http
Authorization: Bearer <jwt_token>
```

Set `JWT_SECRET` (and optionally `JWT_EXPIRES_IN`, default `1d`) in `.env` before using auth endpoints.

### `POST /api/auth/register`

Request:
```json
{
  "name": "Asha Sharma",
  "email": "asha@example.com",
  "password": "StrongPassword123!",
  "role": "CUSTOMER"
}
```

Response (`201 Created`):
```json
{
  "status": "ok",
  "user": {
    "id": "uuid",
    "name": "Asha Sharma",
    "email": "asha@example.com",
    "role": "CUSTOMER",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

### `POST /api/auth/login`

Request:
```json
{
  "email": "asha@example.com",
  "password": "StrongPassword123!"
}
```

Response (`200 OK`):
```json
{
  "status": "ok",
  "token": "<jwt_token>",
  "user": {
    "id": "uuid",
    "name": "Asha Sharma",
    "email": "asha@example.com",
    "role": "CUSTOMER",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

### `GET /api/auth/me`

Header: `Authorization: Bearer <jwt_token>`

Response (`200 OK`):
```json
{
  "status": "ok",
  "user": {
    "id": "uuid",
    "name": "Asha Sharma",
    "email": "asha@example.com",
    "role": "CUSTOMER",
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  }
}
```
