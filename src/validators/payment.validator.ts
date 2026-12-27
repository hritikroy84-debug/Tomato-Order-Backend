import { z } from 'zod';

export const paymentWebhookSchema = z.object({
  id: z.string().trim().min(1, 'Event id is required').max(128),
  type: z.enum(['payment.succeeded', 'payment.failed', 'payment.refunded'], {
    errorMap: () => ({ message: 'Unsupported payment event type' }),
  }),
  data: z.object({
    order_id: z.string().uuid('data.order_id must be a valid UUID'),
    amount: z
      .number()
      .finite()
      .positive('data.amount must be greater than 0')
      .refine(
        (val) => Math.abs(Math.round(val * 100) - val * 100) < 1e-6,
        'data.amount must have at most 2 decimal places',
      ),
  }),
});

export type PaymentWebhookEvent = z.infer<typeof paymentWebhookSchema>;
