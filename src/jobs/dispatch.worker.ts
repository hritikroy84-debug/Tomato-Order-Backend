import { Worker } from 'bullmq';
import type IORedis from 'ioredis';
import {
  createBullMqConnection,
  DISPATCH_QUEUE_NAME,
  type DispatchJobData,
} from '../queues/dispatch.queue';
import {
  handleOfferTimeout,
  processDispatchOrder,
} from '../services/dispatch.service';

let worker: Worker<DispatchJobData> | null = null;
let workerConnection: IORedis | null = null;

export const startDispatchWorker = (): Worker<DispatchJobData> | null => {
  if (worker) {
    return worker;
  }

  workerConnection = createBullMqConnection();
  if (!workerConnection) {
    return null;
  }

  worker = new Worker<DispatchJobData>(
    DISPATCH_QUEUE_NAME,
    async (job) => {
      if (job.data.type === 'DISPATCH_ORDER') {
        return processDispatchOrder(job.data.orderId, job.data.attempt);
      }

      if (job.data.type === 'OFFER_TIMEOUT') {
        return handleOfferTimeout(job.data.orderId, job.data.offerId);
      }

      return null;
    },
    {
      connection: workerConnection,
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(
      `Dispatch job ${job?.id ?? 'unknown'} (${job?.name ?? 'unknown'}) failed: ${err.message}`,
    );
  });

  return worker;
};

export const stopDispatchWorker = async (): Promise<void> => {
  if (worker) {
    await worker.close();
    worker = null;
  }
  if (workerConnection) {
    await workerConnection.quit();
    workerConnection = null;
  }
};
