-- Partial unique indexes guarantee at the database level that an order
-- can have at most ONE active PENDING offer and at most ONE ACCEPTED offer
-- even under concurrent workers or simultaneous rider acceptances.
CREATE UNIQUE INDEX "dispatch_offers_one_pending_per_order_idx"
  ON "dispatch_offers" ("order_id")
  WHERE "status" = 'PENDING';

CREATE UNIQUE INDEX "dispatch_offers_one_accepted_per_order_idx"
  ON "dispatch_offers" ("order_id")
  WHERE "status" = 'ACCEPTED';

-- Transactional outbox table so READY orders are never lost if Redis/BullMQ
-- is temporarily unavailable or the process crashes before enqueueing.
CREATE TYPE "OutboxEventStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "aggregate_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "outbox_events_event_type_aggregate_id_key"
  ON "outbox_events"("event_type", "aggregate_id");
CREATE INDEX "outbox_events_status_created_at_idx"
  ON "outbox_events"("status", "created_at");
