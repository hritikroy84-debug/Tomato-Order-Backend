import type { NextFunction, Request, Response } from 'express';
import { processPaymentWebhook } from '../services/payment.service';
import { AppError } from '../utils/AppError';
import { verifyWebhookSignature } from '../utils/webhookSignature';
import { paymentWebhookSchema } from '../validators/payment.validator';

export const paymentWebhookHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!Buffer.isBuffer(req.body)) {
      throw new AppError(
        'Webhook endpoint requires raw application/json request body',
        400,
      );
    }

    // 1. Verify HMAC-SHA256 signature & timestamp tolerance BEFORE trusting payload
    verifyWebhookSignature(req.body, req.header('X-Signature'));

    // 2. Parse raw JSON safely
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(req.body.toString('utf8'));
    } catch {
      throw new AppError('Invalid JSON payload in webhook body', 400);
    }

    // 3. Validate webhook schema
    const event = paymentWebhookSchema.parse(rawJson);

    // 4. Process payment idempotently inside a database transaction
    const result = await processPaymentWebhook(event);

    res.status(200).json({
      status: 'ok',
      duplicate: result.duplicate,
      payment: result.payment,
    });
  } catch (err) {
    next(err);
  }
};
