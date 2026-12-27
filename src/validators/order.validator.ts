import { OrderStatus } from '@prisma/client';
import { z } from 'zod';

const ORDER_STATUS_VALUES = [
  OrderStatus.PLACED,
  OrderStatus.ACCEPTED,
  OrderStatus.READY,
  OrderStatus.PICKED_UP,
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED,
] as const;

export const orderIdParamSchema = z.object({
  id: z.string().uuid('Order ID must be a valid UUID'),
});

export const idempotencyKeySchema = z
  .string({
    required_error: 'Idempotency-Key header is required',
  })
  .trim()
  .min(1, 'Idempotency-Key header must not be empty')
  .max(128, 'Idempotency-Key header must not exceed 128 characters');

export const createOrderSchema = z
  .object({
    restaurantId: z.string().uuid('restaurantId must be a valid UUID'),
    deliveryAddress: z
      .string()
      .trim()
      .min(3, 'deliveryAddress must be at least 3 characters')
      .max(300, 'deliveryAddress must not exceed 300 characters'),
    deliveryLatitude: z
      .number()
      .finite()
      .min(-90, 'deliveryLatitude must be >= -90')
      .max(90, 'deliveryLatitude must be <= 90'),
    deliveryLongitude: z
      .number()
      .finite()
      .min(-180, 'deliveryLongitude must be >= -180')
      .max(180, 'deliveryLongitude must be <= 180'),
    total: z
      .number()
      .finite()
      .positive('total must be greater than 0')
      .refine(
        (val) => Math.abs(Math.round(val * 100) - val * 100) < 1e-6,
        'total must have at most 2 decimal places',
      ),
  })
  .strict();

export const updateOrderStatusSchema = z
  .object({
    status: z.enum(ORDER_STATUS_VALUES, {
      errorMap: () => ({ message: 'Invalid order status' }),
    }),
  })
  .strict();

export const listOrdersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(ORDER_STATUS_VALUES).optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
