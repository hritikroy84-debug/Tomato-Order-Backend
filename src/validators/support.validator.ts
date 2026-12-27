import { z } from 'zod';

export const supportAskSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(2, 'question must be at least 2 characters')
      .max(500, 'question must not exceed 500 characters'),
    orderId: z.string().uuid('orderId must be a valid UUID').optional(),
  })
  .strict();

export type SupportAskInput = z.infer<typeof supportAskSchema>;
