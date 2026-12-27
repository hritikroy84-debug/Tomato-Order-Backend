import { Prisma, type OrderStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import { enqueueOrderDispatch } from '../queues/dispatch.queue';
import { emitToOrder, emitToUser } from '../sockets/socket';
import type { AuthenticatedUser } from '../types/auth';
import { AppError } from '../utils/AppError';
import type {
  CreateOrderInput,
  ListOrdersQuery,
} from '../validators/order.validator';
import { ORDER_READY_DISPATCH_EVENT } from './dispatch.service';
import {
  assertTransitionPermission,
  assertValidTransition,
} from './orderStateMachine.service';

const orderDetailsSelect = {
  id: true,
  customerId: true,
  restaurantId: true,
  riderId: true,
  status: true,
  total: true,
  deliveryAddress: true,
  deliveryLatitude: true,
  deliveryLongitude: true,
  idempotencyKey: true,
  createdAt: true,
  updatedAt: true,
  restaurant: {
    select: {
      id: true,
      ownerId: true,
      name: true,
      address: true,
      latitude: true,
      longitude: true,
    },
  },
  rider: {
    select: {
      id: true,
      userId: true,
    },
  },
  payments: {
    select: {
      id: true,
      amount: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: 'desc' as const },
  },
} as const;

const createdOrderSelect = {
  id: true,
  status: true,
  total: true,
  restaurantId: true,
  deliveryAddress: true,
  deliveryLatitude: true,
  deliveryLongitude: true,
  createdAt: true,
  updatedAt: true,
} as const;

interface OrderOwnershipInfo {
  customerId: string;
  restaurant: { ownerId: string | null };
  rider: { userId: string } | null;
}

const canAccessOrder = (
  user: AuthenticatedUser,
  order: OrderOwnershipInfo,
): boolean => {
  switch (user.role) {
    case 'ADMIN':
      return true;
    case 'CUSTOMER':
      return order.customerId === user.id;
    case 'RESTAURANT':
      return order.restaurant.ownerId === user.id;
    case 'RIDER':
      return order.rider?.userId === user.id;
    default:
      return false;
  }
};

const stripInternalOwnership = <
  T extends {
    total: { toString(): string };
    restaurant: { ownerId: string | null } & Record<string, unknown>;
    rider: { id: string; userId: string } | null;
  },
>(
  order: T,
) => {
  const { ownerId: _ownerId, ...publicRestaurant } = order.restaurant;
  return {
    ...order,
    total: order.total.toString(),
    restaurant: publicRestaurant,
    rider: order.rider ? { id: order.rider.id } : null,
  };
};

const isUniqueConstraintError = (err: unknown): boolean => {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
};

export interface CreateOrderResult {
  order: {
    id: string;
    status: OrderStatus;
    total: string;
    restaurantId: string;
    deliveryAddress: string;
    deliveryLatitude: number;
    deliveryLongitude: number;
    createdAt: Date;
    updatedAt: Date;
  };
  created: boolean;
}

export const createOrder = async (
  customerId: string,
  idempotencyKey: string,
  input: CreateOrderInput,
): Promise<CreateOrderResult> => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.order.findUnique({
        where: {
          customerId_idempotencyKey: {
            customerId,
            idempotencyKey,
          },
        },
        select: createdOrderSelect,
      });

      if (existing) {
        return {
          order: {
            ...existing,
            total: existing.total.toString(),
          },
          created: false,
        };
      }

      const restaurant = await tx.restaurant.findUnique({
        where: { id: input.restaurantId },
        select: { id: true },
      });

      if (!restaurant) {
        throw new AppError('Restaurant not found', 404);
      }

      const createdOrder = await tx.order.create({
        data: {
          customerId,
          restaurantId: input.restaurantId,
          status: 'PLACED',
          total: new Prisma.Decimal(input.total.toFixed(2)),
          deliveryAddress: input.deliveryAddress,
          deliveryLatitude: input.deliveryLatitude,
          deliveryLongitude: input.deliveryLongitude,
          idempotencyKey,
        },
        select: createdOrderSelect,
      });

      return {
        order: {
          ...createdOrder,
          total: createdOrder.total.toString(),
        },
        created: true,
      };
    });

    return result;
  } catch (err) {
    // Handle concurrent duplicate inserts hitting UNIQUE(customer_id, idempotency_key)
    if (isUniqueConstraintError(err)) {
      const existing = await prisma.order.findUnique({
        where: {
          customerId_idempotencyKey: {
            customerId,
            idempotencyKey,
          },
        },
        select: createdOrderSelect,
      });

      if (existing) {
        return {
          order: {
            ...existing,
            total: existing.total.toString(),
          },
          created: false,
        };
      }
    }

    throw err;
  }
};

export const getOrderById = async (
  orderId: string,
  user: AuthenticatedUser,
) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: orderDetailsSelect,
  });

  if (!order) {
    throw new AppError('Order not found', 404);
  }

  if (!canAccessOrder(user, order)) {
    throw new AppError('You do not have permission to view this order', 403);
  }

  return stripInternalOwnership({
    ...order,
    payments: order.payments.map((payment) => ({
      ...payment,
      amount: payment.amount.toString(),
    })),
  });
};

export const listOrders = async (
  user: AuthenticatedUser,
  query: ListOrdersQuery,
) => {
  const where: Prisma.OrderWhereInput = {};

  switch (user.role) {
    case 'CUSTOMER':
      where.customerId = user.id;
      break;
    case 'RESTAURANT':
      where.restaurant = { ownerId: user.id };
      break;
    case 'RIDER':
      where.rider = { userId: user.id };
      break;
    case 'ADMIN':
      break;
  }

  if (query.status) {
    where.status = query.status;
  }

  const skip = (query.page - 1) * query.limit;

  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      select: orderDetailsSelect,
      orderBy: { createdAt: 'desc' },
      skip,
      take: query.limit,
    }),
    prisma.order.count({ where }),
  ]);

  const totalPages = Math.ceil(total / query.limit);

  return {
    orders: orders.map((order) =>
      stripInternalOwnership({
        ...order,
        payments: order.payments.map((payment) => ({
          ...payment,
          amount: payment.amount.toString(),
        })),
      }),
    ),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
};

export const transitionOrderStatus = async (
  orderId: string,
  targetStatus: OrderStatus,
  user: AuthenticatedUser,
) => {
  const txResult = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        customerId: true,
        riderId: true,
        restaurant: {
          select: { ownerId: true },
        },
        rider: {
          select: { userId: true },
        },
      },
    });

    if (!order) {
      throw new AppError('Order not found', 404);
    }

    if (!canAccessOrder(user, order)) {
      throw new AppError(
        'You do not have permission to modify this order',
        403,
      );
    }

    assertValidTransition(order.status, targetStatus);
    assertTransitionPermission(user.role, order.status, targetStatus);

    // Conditional update prevents concurrent conflicting transitions
    const updateResult = await tx.order.updateMany({
      where: {
        id: orderId,
        status: order.status,
      },
      data: {
        status: targetStatus,
      },
    });

    if (updateResult.count === 0) {
      throw new AppError(
        'Order status was modified concurrently. Please refresh and retry.',
        409,
      );
    }

    // Reliable transactional outbox: ensure READY orders are never lost before enqueueing
    if (targetStatus === 'READY') {
      await tx.outboxEvent.upsert({
        where: {
          eventType_aggregateId: {
            eventType: ORDER_READY_DISPATCH_EVENT,
            aggregateId: orderId,
          },
        },
        create: {
          eventType: ORDER_READY_DISPATCH_EVENT,
          aggregateId: orderId,
          payload: { orderId },
          status: 'PENDING',
        },
        update: {},
      });
    }

    // Release rider carrying capacity safely on terminal order completion/cancellation
    if (
      order.riderId &&
      (targetStatus === 'DELIVERED' || targetStatus === 'CANCELLED')
    ) {
      await tx.$executeRaw`
        UPDATE "riders"
        SET
          "current_load" = GREATEST("current_load" - 1, 0),
          "is_available" = CASE WHEN "is_online" = true THEN true ELSE "is_available" END,
          "updated_at" = NOW()
        WHERE "id" = ${order.riderId}::uuid
      `;
    }

    const resultOrder = await tx.order.findUnique({
      where: { id: orderId },
      select: createdOrderSelect,
    });

    if (!resultOrder) {
      throw new AppError('Order not found after update', 404);
    }

    return {
      order: {
        ...resultOrder,
        total: resultOrder.total.toString(),
      },
      customerId: order.customerId,
    };
  });

  // Broadcast order status change to authorized order & customer rooms
  const statusPayload = {
    orderId: txResult.order.id,
    status: txResult.order.status,
    updatedAt: txResult.order.updatedAt.toISOString(),
  };
  emitToOrder(txResult.order.id, 'order:status', statusPayload);
  emitToUser(txResult.customerId, 'order:status', statusPayload);

  // Non-blocking best-effort enqueue immediately after commit; outbox publisher retries if offline
  if (targetStatus === 'READY') {
    void enqueueOrderDispatch(orderId, 1);
  }

  return txResult.order;
};

export const cancelOrder = async (
  orderId: string,
  user: AuthenticatedUser,
) => {
  return transitionOrderStatus(orderId, 'CANCELLED', user);
};
