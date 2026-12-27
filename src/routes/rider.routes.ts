import { Router } from 'express';
import {
  getNearbyRidersHandler,
  getRiderLocationHandler,
  updateLocationHandler,
} from '../controllers/rider.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';
import { riderLocationRateLimiter } from '../middleware/rateLimit.middleware';

const router = Router();

router.use(authenticate);

router.post(
  '/location',
  requireRole('RIDER'),
  riderLocationRateLimiter,
  updateLocationHandler,
);
router.get('/nearby', requireRole('ADMIN', 'RESTAURANT'), getNearbyRidersHandler);
router.get('/location/:riderId', getRiderLocationHandler);

export default router;
