import app from './app';
import { env } from './config/env';
import { disconnectRedis } from './config/redis';
import {
  startDispatchWorker,
  stopDispatchWorker,
} from './jobs/dispatch.worker';
import {
  startOfflineRiderMonitor,
  stopOfflineRiderMonitor,
} from './jobs/offlineRider.job';
import {
  startOutboxPublisher,
  stopOutboxPublisher,
} from './jobs/outboxPublisher.job';
import { closeDispatchQueue } from './queues/dispatch.queue';
import { closeSocketServer, initSocketServer } from './sockets/socket';

const server = app.listen(env.port, '0.0.0.0', () => {
  initSocketServer(server);
  startOfflineRiderMonitor();
  startOutboxPublisher();
  startDispatchWorker();
  console.log(
    `Tomato Live backend listening on 0.0.0.0:${env.port} (${env.nodeEnv})`,
  );
});

const shutdown = (signal: string): void => {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  stopOfflineRiderMonitor();
  stopOutboxPublisher();
  server.close(() => {
    void Promise.allSettled([
      stopDispatchWorker(),
      closeDispatchQueue(),
      closeSocketServer(),
      disconnectRedis(),
    ]).finally(() => {
      process.exit(0);
    });
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
