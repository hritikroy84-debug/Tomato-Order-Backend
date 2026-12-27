import { prisma } from '../config/prisma';
import { enqueueOrderDispatch } from '../queues/dispatch.queue';
import { ORDER_READY_DISPATCH_EVENT } from '../services/dispatch.service';

const DEFAULT_OUTBOX_POLL_INTERVAL_MS = 10_000;
const MAX_OUTBOX_BATCH = 25;

let outboxTimer: NodeJS.Timeout | null = null;

export const publishPendingOutboxEvents = async (): Promise<number> => {
  const pendingEvents = await prisma.outboxEvent.findMany({
    where: {
      status: 'PENDING',
      eventType: ORDER_READY_DISPATCH_EVENT,
    },
    orderBy: { createdAt: 'asc' },
    take: MAX_OUTBOX_BATCH,
  });

  let publishedCount = 0;

  for (const event of pendingEvents) {
    const result = await enqueueOrderDispatch(event.aggregateId, 1);

    if (result.enqueued) {
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          status: 'PUBLISHED',
          publishedAt: new Date(),
          attempts: { increment: 1 },
          lastError: null,
        },
      });
      publishedCount += 1;
    } else {
      await prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          attempts: { increment: 1 },
          lastError: result.error ?? 'Failed to enqueue dispatch job',
        },
      });
    }
  }

  return publishedCount;
};

export const startOutboxPublisher = (
  intervalMs: number = DEFAULT_OUTBOX_POLL_INTERVAL_MS,
): void => {
  if (outboxTimer) {
    return;
  }

  outboxTimer = setInterval(() => {
    void publishPendingOutboxEvents().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Unknown error';
      console.error(`Outbox publisher error: ${message}`);
    });
  }, intervalMs);

  outboxTimer.unref();
};

export const stopOutboxPublisher = (): void => {
  if (outboxTimer) {
    clearInterval(outboxTimer);
    outboxTimer = null;
  }
};
