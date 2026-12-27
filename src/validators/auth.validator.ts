import { z } from 'zod';

const SELF_REGISTER_ROLES = ['CUSTOMER', 'RESTAURANT', 'RIDER'] as const;

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password must not exceed 72 characters'),
  role: z.enum(SELF_REGISTER_ROLES, {
    errorMap: () => ({
      message: 'Role must be one of CUSTOMER, RESTAURANT, or RIDER',
    }),
  }),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
