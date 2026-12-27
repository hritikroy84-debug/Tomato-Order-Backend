import { Router } from 'express';
import { paymentWebhookHandler } from '../controllers/payment.controller';

const router = Router();

router.post('/webhook', paymentWebhookHandler);

export default router;
