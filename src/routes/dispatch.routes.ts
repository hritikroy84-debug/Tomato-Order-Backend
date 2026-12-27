import { Router } from 'express';
import {
  acceptOfferHandler,
  getDispatchStatusHandler,
  rejectOfferHandler,
} from '../controllers/dispatch.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';

const router = Router();

router.use(authenticate);

router.post('/:orderId/accept', requireRole('RIDER'), acceptOfferHandler);
router.post('/:orderId/reject', requireRole('RIDER'), rejectOfferHandler);
router.get('/:orderId/status', getDispatchStatusHandler);

export default router;
