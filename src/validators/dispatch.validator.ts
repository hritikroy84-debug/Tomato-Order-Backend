import { z } from 'zod';

export const dispatchOrderIdParamSchema = z.object({
  orderId: z.string().uuid('orderId must be a valid UUID'),
});
