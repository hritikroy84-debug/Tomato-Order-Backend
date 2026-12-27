import { Prisma, type PaymentStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import { AppError } from '../utils/AppError';
import type { PaymentWebhookEvent } from '../validators/payment.validator';

const EVENT_TYPE_TO_STATUS: Record<PaymentWebhookEvent['type'], PaymentStatus> = {
  'payment.succeeded': 'CAPTURED',
  'payment.failed': 'FAILED',
  'payment.refunded': 'REFUNDED',
};

const isUniqueConstraintError = (err: unknown): boolean => {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
};

const paymentSelect = {
  id: true,
  orderId: true,
  amount: true,
  status: true,
  providerEventId: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface ProcessPaymentResult {
  payment: {
    id: string;
    orderId: string;
    amount: string;
    status: PaymentStatus;
    providerEventId: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
  duplicate: boolean;
}

export const processPaymentWebhook = async (
  event: PaymentWebhookEvent,
): Promise<ProcessPaymentResult> => {
  const mappedStatus = EVENT_TYPE_TO_STATUS[event.type];

  try {
    return await prisma.$transaction(async (tx) => {
      // Replay protection: check providerEventId uniqueness before creating
      const existing = await tx.payment.findUnique({
        where: { providerEventId: event.id },
        select: paymentSelect,
      });

      if (existing) {
        return {
          payment: { ...existing, amount: existing.amount.toString() },
          duplicate: true,
        };
      }

      const order = await tx.order.findUnique({
        where: { id: event.data.order_id },
        select: { id: true, total: true, status: true },
      });

      if (!order) {
        throw new AppError('Order not found for payment event', 404);
      }

      const expectedCents = Math.round(Number(order.total.toString()) * 100);
      const receivedCents = Math.round(event.data.amount * 100);
      if (expectedCents !== receivedCents) {
        throw new AppError('Payment amount does not match order total', 400);
      }

      const created = await tx.payment.create({
        data: {
          orderId: order.id,
          amount: new Prisma.Decimal(event.data.amount.toFixed(2)),
          status: mappedStatus,
          providerEventId: event.id,
        },
        select: paymentSelect,
      });

      return {
        payment: { ...created, amount: created.amount.toString() },
        duplicate: false,
      };
    });
  } catch (err) {
    // Handle concurrent duplicate webhook replay hitting UNIQUE(provider_event_id)
    if (isUniqueConstraintError(err)) {
      const existing = await prisma.payment.findUnique({
        where: { providerEventId: event.id },
        select: paymentSelect,
      });

      if (existing) {
        return {
          payment: { ...existing, amount: existing.amount.toString() },
          duplicate: true,
        };
      }
    }

    throw err;
  }
};
