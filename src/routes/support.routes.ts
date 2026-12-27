import { Router } from 'express';
import { askSupportHandler } from '../controllers/support.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';
import { supportRateLimiter } from '../middleware/rateLimit.middleware';

const router = Router();

router.post(
  '/ask',
  authenticate,
  requireRole('CUSTOMER'),
  supportRateLimiter,
  askSupportHandler,
);

export default router;
