# Tomato Live — Architecture Overview

This document outlines the backend structure, data model, and planned architecture for **Tomato Live**.

## System Architecture Diagram

```mermaid
flowchart LR
    Client["Customers / Restaurants / Riders"] -->|HTTP REST| API["Express API (TypeScript)"]
    Client <-->|WebSocket + JWT| IO["Socket.IO Server"]
    API -->|Prisma ORM + Raw PostGIS| PG[("PostgreSQL + PostGIS")]
    API -->|GEOADD / GEOSEARCH| Redis[("Redis")]
    API -->|Outbox + Jobs| Q["BullMQ (order-dispatch)"]
    Q --> Worker["Dispatch Worker"]
    Worker --> PG
    Worker --> Redis
    Worker --> IO
    Provider["Payment Provider"] -->|Raw Body + X-Signature| API
```

## Engineering Trade-Offs

- **PostgreSQL as final authority:** Redis GEO accelerates nearby-rider lookups, but every assignment, capacity check, idempotency guarantee, and webhook replay check is enforced atomically in PostgreSQL (`FOR UPDATE`, partial unique indexes, `CHECK` constraints).
- **Transactional Outbox vs. direct enqueue:** Writing an `outbox_events` row in the `READY` transition transaction guarantees no order is silently dropped if Redis is briefly unavailable.
- **Straight-line ETA vs. routing API:** Uses Haversine distance (`straight_line_estimate`) to stay self-contained and predictable without external routing keys; explicitly labeled in API responses.
- **Rule-based support fallback:** Guarantees factual answers grounded strictly in database state with zero hallucination risk when no external LLM is configured.

## Current Implementation

### Phase 1: Bootstrap
- `src/config/env.ts`: Loads environment variables via `dotenv` and exports typed configuration with safe defaults (no hardcoded secrets).
- `src/utils/AppError.ts`: Operational error class carrying an HTTP status code.
- `src/middleware/errorHandler.ts`: 404 handler and centralized Express error-handling middleware.
- `src/routes/health.routes.ts`: Defines `GET /health`.
- `src/app.ts`: Composes the Express app, JSON parsing middleware, routes, 404 handler, and error handler.
- `src/server.ts`: Starts the HTTP server listening on the configured `PORT`.

### Phase 2: Database Foundation
- `prisma/schema.prisma`: PostgreSQL data models, enums, constraints, and indexes.
- `prisma/migrations/0001_init/migration.sql`: Initial SQL migration enabling `postgis`, creating tables, foreign keys, `CHECK` constraints, B-tree indexes, and a `GIST` spatial index on `riders.current_location`.
- `src/config/prisma.ts`: Singleton Prisma client and `checkDatabaseConnection()` helper (lazy; does not connect on import).
- `src/config/redis.ts`: Lazy `ioredis` client factory and `checkRedisConnection()` helper (does not connect when `REDIS_URL` is unset).

## Data Models & Relationships

```mermaid
erDiagram
    USER ||--o| RIDER : "has optional profile"
    USER ||--o{ ORDER : "places"
    RESTAURANT ||--o{ ORDER : "receives"
    RIDER ||--o{ ORDER : "delivers"
    ORDER ||--o{ PAYMENT : "paid by"
    ORDER ||--o{ DISPATCH_OFFER : "generates"
    RIDER ||--o{ DISPATCH_OFFER : "receives"
```

### Entities

- **User (`users`)**: Customers, restaurants, riders, and admins. Has unique `email` and `role` (`CUSTOMER`, `RESTAURANT`, `RIDER`, `ADMIN`).
- **Restaurant (`restaurants`)**: Pickup venue with `address`, `latitude`, and `longitude`.
- **Rider (`riders`)**: 1-to-1 profile linked to a `User` (`user_id` unique). Tracks `isOnline`, `isAvailable`, `capacity`, `currentLoad`, PostGIS `current_location geography(Point, 4326)`, and `last_location_update`.
- **Order (`orders`)**: Links a customer (`User`), a `Restaurant`, and optionally a `Rider`. Tracks `status` (`PLACED`, `ACCEPTED`, `READY`, `PICKED_UP`, `DELIVERED`, `CANCELLED`), `total` (`Decimal(10, 2)`), delivery coordinates, and `idempotency_key` (unique per `customer_id`).
- **Payment (`payments`)**: Belongs to an `Order`. Tracks `amount` (`Decimal(10, 2)`), `status` (`PENDING`, `AUTHORIZED`, `CAPTURED`, `FAILED`, `REFUNDED`), and nullable unique `provider_event_id` for webhook idempotency.
- **DispatchOffer (`dispatch_offers`)**: Links an `Order` to a candidate `Rider` with `status` (`PENDING`, `ACCEPTED`, `REJECTED`, `EXPIRED`), `expiresAt`, and `respondedAt`. Unique per `(order_id, rider_id)`.

### Order State Machine

Normal lifecycle:

```text
PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED
```

Cancellation rules:
- `PLACED -> CANCELLED` (allowed)
- `ACCEPTED -> CANCELLED` (allowed)
- `READY`, `PICKED_UP`, `DELIVERED` cannot be cancelled (`409 Conflict`)
- `DELIVERED` and `CANCELLED` are terminal states

Implemented in `src/services/orderStateMachine.service.ts` with separate checks for transition legality (`409`) and role permission (`403`). Even `ADMIN` users cannot bypass state-machine legality.

### Idempotency & Concurrency

- **Order creation idempotency:** `orders` enforces `UNIQUE (customer_id, idempotency_key)`. Repeated requests from the same customer with the same `Idempotency-Key` return the existing order; concurrent duplicate inserts catching Prisma `P2002` re-read and return the committed order.
- **Status transition concurrency:** Updates run inside `prisma.$transaction` using a conditional `updateMany({ where: { id, status: expectedStatus }, data: { status: targetStatus } })`. If `count === 0`, another transaction changed the row first and the request fails cleanly with `409 Conflict`.

### Asynchronous Dispatch Engine

```mermaid
sequenceDiagram
    participant R as Restaurant
    participant API as Express API
    participant DB as PostgreSQL
    participant Q as BullMQ / Redis
    participant W as Dispatch Worker
    participant IO as Socket.IO
    participant DR as Rider

    R->>API: PATCH /api/orders/:id/status (READY)
    API->>DB: TX: update status=READY + insert OutboxEvent
    API-->>R: 200 OK (non-blocking)
    API-)Q: enqueue DISPATCH_ORDER
    Q->>W: processDispatchOrder(orderId)
    W->>DB: verify READY & riderId IS NULL
    W->>Q: Redis GEO nearby (PostGIS fallback)
    W->>DB: create DispatchOffer (PENDING, +30s)
    W-)Q: enqueue OFFER_TIMEOUT (delay 30s)
    W-)IO: emit dispatch:offer -> user:riderUserId
    DR->>API: POST /api/dispatch/:orderId/accept
    API->>DB: TX: SELECT FOR UPDATE + capacity check + conditional update
    API-)IO: emit dispatch:assigned -> customer & rider
```

- **Double-assignment protection:**
  - PostgreSQL partial unique indexes (`dispatch_offers_one_pending_per_order_idx`, `dispatch_offers_one_accepted_per_order_idx`).
  - `SELECT ... FOR UPDATE` row lock on `orders` inside `prisma.$transaction`.
  - Conditional `updateMany({ where: { id, status: 'READY', riderId: null } })`.
- **Rider capacity protection:** Atomic SQL `UPDATE riders SET current_load = current_load + 1 WHERE id = $1 AND is_online = true AND current_load < capacity`, backed by the table `CHECK (current_load >= 0 AND current_load <= capacity)`. Load is atomically decremented when an assigned order transitions to `DELIVERED` or `CANCELLED`.
- **30-second timeout & late acceptance:** Delayed BullMQ job (`offer-timeout-<offerId>`) marks `PENDING` offers with `expires_at <= NOW()` as `EXPIRED` and schedules the next eligible rider. Late acceptance checks `expiresAt <= now` under lock, marks `EXPIRED`, and returns `409 Conflict`.
- **Retry & failure recovery:** Transactional `outbox_events` table guarantees `READY` orders are never lost if Redis is down or the process crashes before enqueueing; `src/jobs/outboxPublisher.job.ts` retries unpublished events. Deterministic BullMQ `jobId`s prevent duplicate active jobs.

### Real-Time Tracking & ETA Flow

- **Socket.IO Rooms:**
  - `user:<userId>` — joined automatically after JWT handshake verification for private dispatch/status alerts.
  - `order:<orderId>` — joined only after `order:subscribe` verifies ownership/role against PostgreSQL (`getOrderTrackingSnapshot`). Reconnecting clients immediately receive `order:tracking:snapshot`.
- **Broadcasting Flow:** `POST /api/riders/location` persists to PostGIS + Redis GEO → triggers `broadcastRiderLocationForActiveOrders` → emits `rider:location` and recalculated `order:eta` strictly to each active assigned `order:<orderId>` room. Order state transitions emit `order:status` to both `order:<orderId>` and `user:<customerId>`.
- **ETA Service (`src/services/eta.service.ts`):** Haversine straight-line estimate (`distanceType: 'straight_line_estimate'`) with configurable speed (`ETA_AVG_SPEED_KMH`) and status-dependent prep buffer. Clearly distinguished from real road-network routing.

### Payment Webhook Verification Flow

1. `/api/payments/webhook` is mounted with `express.raw({ type: 'application/json' })` **before** `express.json()`.
2. `verifyWebhookSignature` parses `X-Signature: t=<unix>,v1=<hex>`, rejects timestamps older/newer than `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` (default `300s`), recomputes HMAC-SHA256 over `<timestamp>.<rawBody>`, and compares via `crypto.timingSafeEqual`.
3. Inside `prisma.$transaction`, `processPaymentWebhook` checks `UNIQUE (provider_event_id)` for replay/idempotency, verifies order existence and exact amount match, and creates the `Payment` row (`P2002` races return `duplicate: true`).

### Customer Support Architecture

- **Data Layer (`src/services/supportData.service.ts`):** Queries real order, restaurant, payment, dispatch offer, and rider location (Redis cache with PostGIS fallback) strictly scoped to `req.user.id`.
- **Reasoning Layer (`src/services/supportAi.service.ts`):** Separated from controllers and Prisma. Classifies operational delay reasons (`RESTAURANT_PREPARATION_DELAY`, `RIDER_ASSIGNMENT_DELAY`, `RIDER_MOVEMENT_DELAY`, `UNKNOWN_DELAY`, `NONE`) and produces honest answers with `mode: 'rule_based_fallback'` when no external AI provider is configured.

### Bonus Features & Known Limitations

- **Batch Delivery:** Evaluates compatibility strictly in `batchDelivery.service.ts` (disabled cleanly via `BATCH_DELIVERY_ENABLED=false`). Each order assignment still executes atomically in PostgreSQL.
- **Surge-Aware Priority:** Computes demand/supply multiplier to weight priority score (`distanceKm / surgeMultiplier`) without ever overriding online, staleness (`<60s`), or capacity rules.
- **Rate Limiting:** In-memory fixed-window limiter keyed by `userId` (or IP). For multi-instance horizontal scaling, replace the in-memory `Map` with a Redis-backed limiter (e.g., `INCR` + `EXPIRE`).
- **Known Limitations:** Live PostgreSQL + PostGIS and Redis instances were not available in this build environment, so multi-connection database concurrency tests and the 100-rider/300-order simulator have not yet been executed against live infrastructure.

### Location Storage Strategy

- **PostgreSQL + PostGIS (Source of Truth):** `riders.current_location` stores geographical points as `geography(Point, 4326)` with a `GIST` index (`riders_current_location_gix`) and `last_location_update` timestamp. Writes use `ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography`, and fallback proximity searches use `ST_DWithin` + `ST_Distance` via parameterized Prisma `$queryRaw`.
- **Redis GEO (Hot Path):**
  - `riders:locations` — Sorted set storing `(longitude, latitude, riderId)` updated via `GEOADD` and queried via `GEOSEARCH ... BYRADIUS ... WITHDIST`.
  - `riders:location:meta:<riderId>` — JSON string `{ latitude, longitude, updatedAt }` with a `60s` TTL (`EX 60`) for automatic stale detection.
- **Location Update Flow:** Authenticated `RIDER` sends `POST /api/riders/location` (every ~5s) → rider identity resolved via `userId` → persisted to PostGIS → pipelined update to Redis GEO + 60s metadata key. If Redis fails, the PostGIS write still succeeds and `cacheSynced: false` is returned explicitly.
- **Offline Detection (60s Threshold):**
  - Read-time check: `GET /api/riders/nearby` and `GET /api/riders/location/:riderId` exclude/flag riders whose `lastLocationUpdate` is older than 60 seconds.
  - Background monitor: `src/jobs/offlineRider.job.ts` periodically (every 30s) marks stale online riders `isOnline: false, isAvailable: false` in PostgreSQL and removes them from Redis GEO.
- **Failure-Handling Strategy:** If Redis is unavailable or returns stale/expired metadata, `GET /api/riders/nearby` falls back automatically to PostGIS `ST_DWithin`. PostgreSQL write failures surface as errors so location updates are never silently lost.

## Planned Architecture (Subsequent Phases)

| Layer | Directory | Responsibility |
| --- | --- | --- |
| Configuration | `src/config/` | Env parsing, PostgreSQL/Prisma client, Redis connection |
| Routing | `src/routes/` | Express routers mapping endpoints to middleware and controllers |
| Validation | `src/validators/` | Zod schemas for request body/query/params validation |
| Middleware | `src/middleware/` | Auth (JWT), role checks, rate limiting, error handling |
| Controllers | `src/controllers/` | Thin HTTP layer translating requests/responses |
| Services | `src/services/` | Core domain logic (orders, dispatch, payments, auth) |
| Queues | `src/queues/` | BullMQ queue definitions backed by Redis |
| Jobs | `src/jobs/` | Async worker processors (dispatch timeouts, notifications) |
| Realtime | `src/sockets/` | Socket.IO event handlers for live order/rider updates |
| Data Model | `prisma/` | Prisma schema and SQL migrations (PostgreSQL + PostGIS) |
| Tests | `tests/` | Jest unit tests and Supertest integration tests |

## Connectivity Status

- **PostgreSQL + PostGIS:** Schema and migration ready; live instance not configured in this environment.
- **Redis:** Client configured; live instance not configured in this environment.
