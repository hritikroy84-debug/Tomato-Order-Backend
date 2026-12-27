import { Router } from 'express';
import {
  cancelOrderHandler,
  createOrderHandler,
  getOrderHandler,
  getOrderTrackingHandler,
  listOrdersHandler,
  updateOrderStatusHandler,
} from '../controllers/order.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';
import { orderCreateRateLimiter } from '../middleware/rateLimit.middleware';

const router = Router();

router.use(authenticate);

router.post(
  '/',
  requireRole('CUSTOMER'),
  orderCreateRateLimiter,
  createOrderHandler,
);
router.get('/', listOrdersHandler);
router.get('/:id/tracking', getOrderTrackingHandler);
router.get('/:id', getOrderHandler);
router.patch('/:id/status', updateOrderStatusHandler);
router.post('/:id/cancel', cancelOrderHandler);

export default router;
