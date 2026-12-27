import { Router, type Request, type Response } from 'express';
import { env } from '../config/env';
import { checkDatabaseConnection } from '../config/prisma';
import { checkRedisConnection } from '../config/redis';

const router = Router();

router.get('/', async (req: Request, res: Response) => {
  const deep = req.query.deep === 'true';

  if (!deep) {
    res.status(200).json({
      status: 'ok',
      service: 'tomato-live-backend',
      environment: env.nodeEnv,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
    return;
  }

  const [database, redis] = await Promise.all([
    checkDatabaseConnection(),
    checkRedisConnection(),
  ]);

  const healthy = database.connected && redis.connected;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'tomato-live-backend',
    environment: env.nodeEnv,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    dependencies: {
      database,
      redis,
    },
  });
});

export default router;
