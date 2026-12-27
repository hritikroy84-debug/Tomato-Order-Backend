import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../config/env';

export const DISPATCH_QUEUE_NAME = 'order-dispatch';

export type DispatchJobData =
  | {
      type: 'DISPATCH_ORDER';
      orderId: string;
      attempt: number;
    }
  | {
      type: 'OFFER_TIMEOUT';
      orderId: string;
      offerId: string;
    };

let queueConnection: IORedis | null = null;
let dispatchQueue: Queue<DispatchJobData> | null = null;

export const createBullMqConnection = (): IORedis | null => {
  if (!env.redisUrl) {
    return null;
  }

  const connection = new IORedis(env.redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
  });

  connection.on('error', (err) => {
    console.error('BullMQ Redis error:', err.message);
  });

  return connection;
};

export const getDispatchQueue = (): Queue<DispatchJobData> | null => {
  if (!env.redisUrl) {
    return null;
  }

  if (!dispatchQueue) {
    queueConnection = createBullMqConnection();
    if (!queueConnection) {
      return null;
    }

    dispatchQueue = new Queue<DispatchJobData>(DISPATCH_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 2000,
        },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    });
  }

  return dispatchQueue;
};

export const enqueueOrderDispatch = async (
  orderId: string,
  attempt = 1,
  delayMs = 0,
): Promise<{ enqueued: boolean; error?: string }> => {
  try {
    const queue = getDispatchQueue();
    if (!queue) {
      return { enqueued: false, error: 'REDIS_URL is not configured' };
    }

    await queue.add(
      'dispatch-order',
      { type: 'DISPATCH_ORDER', orderId, attempt },
      {
        // Deterministic jobId deduplicates concurrent dispatch scheduling for the same attempt
        jobId: `dispatch-${orderId}-attempt-${attempt}`,
        delay: delayMs,
      },
    );

    return { enqueued: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown queue error';
    console.warn(`Failed to enqueue dispatch for order ${orderId}: ${message}`);
    return { enqueued: false, error: message };
  }
};

export const enqueueOfferTimeout = async (
  orderId: string,
  offerId: string,
  timeoutMs: number = env.dispatchOfferTimeoutMs,
): Promise<{ enqueued: boolean; error?: string }> => {
  try {
    const queue = getDispatchQueue();
    if (!queue) {
      return { enqueued: false, error: 'REDIS_URL is not configured' };
    }

    await queue.add(
      'offer-timeout',
      { type: 'OFFER_TIMEOUT', orderId, offerId },
      {
        jobId: `offer-timeout-${offerId}`,
        delay: timeoutMs,
      },
    );

    return { enqueued: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown queue error';
    console.warn(`Failed to enqueue timeout for offer ${offerId}: ${message}`);
    return { enqueued: false, error: message };
  }
};

export const closeDispatchQueue = async (): Promise<void> => {
  if (dispatchQueue) {
    await dispatchQueue.close();
    dispatchQueue = null;
  }
  if (queueConnection) {
    await queueConnection.quit();
    queueConnection = null;
  }
};
