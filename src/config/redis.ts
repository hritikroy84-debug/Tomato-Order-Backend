import Redis from 'ioredis';
import { env } from './env';

let redisClient: Redis | null = null;

export const getRedisClient = (): Redis | null => {
  if (!env.redisUrl) {
    return null;
  }

  if (!redisClient) {
    redisClient = new Redis(env.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });

    redisClient.on('error', (err) => {
      console.error('Redis connection error:', err.message);
    });
  }

  return redisClient;
};

export interface RedisCheckResult {
  connected: boolean;
  error?: string;
}

export const checkRedisConnection = async (): Promise<RedisCheckResult> => {
  const client = getRedisClient();
  if (!client) {
    return { connected: false, error: 'REDIS_URL is not configured' };
  }

  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const pong = await client.ping();
    return { connected: pong === 'PONG' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown Redis error';
    return { connected: false, error: message };
  }
};

export const disconnectRedis = async (): Promise<void> => {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
};
