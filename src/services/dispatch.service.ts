import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import {
  enqueueOfferTimeout,
  enqueueOrderDispatch,
} from '../queues/dispatch.queue';
import { emitToUser } from '../sockets/socket';
import type { AuthenticatedUser } from '../types/auth';
import { AppError } from '../utils/AppError';
import { findNearbyRiders } from './riderLocation.service';

export const ORDER_READY_DISPATCH_EVENT = 'ORDER_READY_DISPATCH';
export const DISPATCH_RETRY_DELAY_MS = 10_000;

const isUniqueConstraintError = (err: unknown): boolean => {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
};

export interface DispatchAttemptResult {
  outcome:
    | 'OFFER_CREATED'
    | 'ALREADY_ASSIGNED'
    | 'NOT_DISPATCHABLE'
    | 'ACTIVE_OFFER_EXISTS'
    | 'NO_RIDER_FOUND'
    | 'CONCURRENT_OFFER_CONFLICT';
  offerId?: string;
  riderId?: string;
  distanceKm?: number;
  shouldRetry?: boolean;
}

export const processDispatchOrder = async (
  orderId: string,
  attempt = 1,
): Promise<DispatchAttemptResult> => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      riderId: true,
      customerId: true,
      restaurant: {
        select: {
          id: true,
          name: true,
          latitude: true,
          longitude: true,
        },
      },
      dispatchOffers: {
        select: {
          id: true,
          riderId: true,
          status: true,
          expiresAt: true,
        },
      },
    },
  });

  if (!order) {
    return { outcome: 'NOT_DISPATCHABLE' };
  }

  if (order.riderId !== null) {
    return { outcome: 'ALREADY_ASSIGNED' };
  }

  if (order.status !== 'READY') {
    return { outcome: 'NOT_DISPATCHABLE' };
  }

  const now = new Date();

  // Expire any stale PENDING offer before searching again
  const stalePendingOffers = order.dispatchOffers.filter(
    (offer) => offer.status === 'PENDING' && offer.expiresAt <= now,
  );
  if (stalePendingOffers.length > 0) {
    await prisma.dispatchOffer.updateMany({
      where: {
        id: { in: stalePendingOffers.map((o) => o.id) },
        status: 'PENDING',
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });
  }

  // Idempotency guard: if an unexpired PENDING offer already exists, do not create another
  const activeOffer = order.dispatchOffers.find(
    (offer) => offer.status === 'PENDING' && offer.expiresAt > now,
  );
  if (activeOffer) {
    return {
      outcome: 'ACTIVE_OFFER_EXISTS',
      offerId: activeOffer.id,
      riderId: activeOffer.riderId,
    };
  }

  const previouslyOfferedRiderIds = new Set(
    order.dispatchOffers.map((offer) => offer.riderId),
  );

  // Straight-line geographical distance via Redis GEO (or PostGIS ST_DWithin fallback)
  const nearbyResult = await findNearbyRiders(
    order.restaurant.latitude,
    order.restaurant.longitude,
    env.dispatchRadiusKm,
  );

  const selectedCandidate = nearbyResult.riders.find(
    (candidate) => !previouslyOfferedRiderIds.has(candidate.riderId),
  );

  if (!selectedCandidate) {
    const shouldRetry = attempt < env.dispatchMaxNoRiderRetries;
    emitToUser(order.customerId, shouldRetry ? 'dispatch:progress' : 'dispatch:failed', {
      orderId: order.id,
      status: shouldRetry ? 'SEARCHING_RIDER' : 'NO_RIDERS_AVAILABLE',
      attempt,
      distanceType: 'straight_line_km',
    });

    if (shouldRetry) {
      await enqueueOrderDispatch(order.id, attempt + 1, DISPATCH_RETRY_DELAY_MS);
    }

    return { outcome: 'NO_RIDER_FOUND', shouldRetry };
  }

  const riderRecord = await prisma.rider.findUnique({
    where: { id: selectedCandidate.riderId },
    select: { id: true, userId: true },
  });

  if (!riderRecord) {
    return { outcome: 'NO_RIDER_FOUND', shouldRetry: attempt < env.dispatchMaxNoRiderRetries };
  }

  const expiresAt = new Date(Date.now() + env.dispatchOfferTimeoutMs);

  let createdOffer: { id: string; riderId: string; expiresAt: Date };
  try {
    createdOffer = await prisma.$transaction(async (tx) => {
      const currentOrder = await tx.order.findUnique({
        where: { id: order.id },
        select: { status: true, riderId: true },
      });

      if (!currentOrder || currentOrder.status !== 'READY' || currentOrder.riderId !== null) {
        throw new AppError('Order is no longer available for dispatch', 409);
      }

      return tx.dispatchOffer.create({
        data: {
          orderId: order.id,
          riderId: riderRecord.id,
          status: 'PENDING',
          expiresAt,
        },
        select: {
          id: true,
          riderId: true,
          expiresAt: true,
        },
      });
    });
  } catch (err) {
    // Partial unique index dispatch_offers_one_pending_per_order_idx or duplicate rider offer
    if (isUniqueConstraintError(err)) {
      return { outcome: 'CONCURRENT_OFFER_CONFLICT' };
    }
    if (err instanceof AppError && err.statusCode === 409) {
      return { outcome: 'ALREADY_ASSIGNED' };
    }
    throw err;
  }

  // Schedule deterministic 30s timeout job
  await enqueueOfferTimeout(order.id, createdOffer.id, env.dispatchOfferTimeoutMs);

  // Notify selected rider and customer via user-specific rooms only
  emitToUser(riderRecord.userId, 'dispatch:offer', {
    offerId: createdOffer.id,
    orderId: order.id,
    restaurantName: order.restaurant.name,
    straightLineDistanceKm: selectedCandidate.distanceKm,
    expiresAt: createdOffer.expiresAt.toISOString(),
  });

  emitToUser(order.customerId, 'dispatch:progress', {
    orderId: order.id,
    status: 'OFFER_SENT',
    attempt,
  });

  return {
    outcome: 'OFFER_CREATED',
    offerId: createdOffer.id,
    riderId: createdOffer.riderId,
    distanceKm: selectedCandidate.distanceKm,
  };
};

interface LockedOrderRow {
  id: string;
  status: string;
  rider_id: string | null;
  customer_id: string;
}

interface UpdatedRiderLoadRow {
  id: string;
  current_load: number;
  capacity: number;
}

export const acceptDispatchOffer = async (
  orderId: string,
  riderUserId: string,
) => {
  const rider = await prisma.rider.findUnique({
    where: { userId: riderUserId },
    select: { id: true, userId: true },
  });

  if (!rider) {
    throw new AppError('Rider profile not found for authenticated user', 404);
  }

  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    // 1. Row-level lock on the order prevents simultaneous double assignment
    const lockedOrders = await tx.$queryRaw<LockedOrderRow[]>`
      SELECT "id", "status", "rider_id", "customer_id"
      FROM "orders"
      WHERE "id" = ${orderId}::uuid
      FOR UPDATE
    `;

    const order = lockedOrders[0];
    if (!order) {
      throw new AppError('Order not found', 404);
    }

    if (order.rider_id !== null) {
      throw new AppError('Order has already been assigned to a rider', 409);
    }

    if (order.status !== 'READY') {
      throw new AppError(
        `Order cannot be assigned while in status ${order.status}`,
        409,
      );
    }

    // 2. Validate active offer belongs strictly to this rider
    const offer = await tx.dispatchOffer.findUnique({
      where: {
        orderId_riderId: {
          orderId,
          riderId: rider.id,
        },
      },
      select: {
        id: true,
        status: true,
        expiresAt: true,
      },
    });

    if (!offer) {
      throw new AppError('No dispatch offer found for this rider and order', 403);
    }

    if (offer.status !== 'PENDING') {
      throw new AppError(
        `Dispatch offer is no longer active (current status: ${offer.status})`,
        409,
      );
    }

    if (offer.expiresAt <= now) {
      await tx.dispatchOffer.updateMany({
        where: {
          id: offer.id,
          status: 'PENDING',
          expiresAt: { lte: now },
        },
        data: { status: 'EXPIRED' },
      });
      throw new AppError('Dispatch offer has expired', 409);
    }

    // 3. Atomic rider capacity check & increment (also protected by DB CHECK constraint)
    const updatedRiders = await tx.$queryRaw<UpdatedRiderLoadRow[]>`
      UPDATE "riders"
      SET
        "current_load" = "current_load" + 1,
        "is_available" = CASE WHEN ("current_load" + 1) >= "capacity" THEN false ELSE "is_available" END,
        "updated_at" = ${now}
      WHERE "id" = ${rider.id}::uuid
        AND "is_online" = true
        AND "current_load" < "capacity"
      RETURNING "id", "current_load", "capacity"
    `;

    if (updatedRiders.length === 0) {
      throw new AppError('Rider is offline or at maximum carrying capacity', 409);
    }

    // 4. Atomic offer acceptance
    const acceptedOffer = await tx.dispatchOffer.updateMany({
      where: {
        id: offer.id,
        status: 'PENDING',
        expiresAt: { gt: now },
      },
      data: {
        status: 'ACCEPTED',
        respondedAt: now,
      },
    });

    if (acceptedOffer.count === 0) {
      throw new AppError('Dispatch offer is no longer active or has expired', 409);
    }

    // 5. Atomic order assignment
    const assignedOrder = await tx.order.updateMany({
      where: {
        id: orderId,
        status: 'READY',
        riderId: null,
      },
      data: {
        riderId: rider.id,
      },
    });

    if (assignedOrder.count === 0) {
      throw new AppError('Order has already been assigned to another rider', 409);
    }

    return {
      orderId,
      customerId: order.customer_id,
      riderId: rider.id,
      offerId: offer.id,
      currentLoad: updatedRiders[0].current_load,
      capacity: updatedRiders[0].capacity,
      acceptedAt: now,
    };
  });

  emitToUser(result.customerId, 'dispatch:assigned', {
    orderId: result.orderId,
    riderId: result.riderId,
    assignedAt: result.acceptedAt.toISOString(),
  });

  emitToUser(rider.userId, 'dispatch:assigned', {
    orderId: result.orderId,
    offerId: result.offerId,
    currentLoad: result.currentLoad,
    capacity: result.capacity,
    assignedAt: result.acceptedAt.toISOString(),
  });

  return {
    orderId: result.orderId,
    riderId: result.riderId,
    offerId: result.offerId,
    status: 'ACCEPTED' as const,
    currentLoad: result.currentLoad,
    capacity: result.capacity,
    acceptedAt: result.acceptedAt,
  };
};

export const rejectDispatchOffer = async (
  orderId: string,
  riderUserId: string,
) => {
  const rider = await prisma.rider.findUnique({
    where: { userId: riderUserId },
    select: { id: true },
  });

  if (!rider) {
    throw new AppError('Rider profile not found for authenticated user', 404);
  }

  const now = new Date();

  const offer = await prisma.dispatchOffer.findUnique({
    where: {
      orderId_riderId: {
        orderId,
        riderId: rider.id,
      },
    },
    select: {
      id: true,
      status: true,
      expiresAt: true,
    },
  });

  if (!offer) {
    throw new AppError('No dispatch offer found for this rider and order', 403);
  }

  if (offer.status !== 'PENDING') {
    throw new AppError(
      `Dispatch offer is no longer active (current status: ${offer.status})`,
      409,
    );
  }

  const updated = await prisma.dispatchOffer.updateMany({
    where: {
      id: offer.id,
      status: 'PENDING',
    },
    data: {
      status: 'REJECTED',
      respondedAt: now,
    },
  });

  if (updated.count === 0) {
    throw new AppError('Dispatch offer is no longer active', 409);
  }

  // Trigger next eligible rider lookup asynchronously
  void enqueueOrderDispatch(orderId, 1);

  return {
    orderId,
    offerId: offer.id,
    status: 'REJECTED' as const,
    respondedAt: now,
  };
};

export const handleOfferTimeout = async (
  orderId: string,
  offerId: string,
): Promise<{ expired: boolean; nextDispatchScheduled: boolean }> => {
  const now = new Date();

  const updated = await prisma.dispatchOffer.updateMany({
    where: {
      id: offerId,
      orderId,
      status: 'PENDING',
      expiresAt: { lte: now },
    },
    data: {
      status: 'EXPIRED',
    },
  });

  if (updated.count === 0) {
    return { expired: false, nextDispatchScheduled: false };
  }

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { status: true, riderId: true },
  });

  if (order && order.status === 'READY' && order.riderId === null) {
    const queueResult = await enqueueOrderDispatch(orderId, 1);
    return { expired: true, nextDispatchScheduled: queueResult.enqueued };
  }

  return { expired: true, nextDispatchScheduled: false };
};

export const getDispatchStatus = async (
  orderId: string,
  user: AuthenticatedUser,
) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      customerId: true,
      riderId: true,
      restaurant: { select: { ownerId: true } },
      rider: { select: { id: true, userId: true } },
      dispatchOffers: {
        select: {
          id: true,
          riderId: true,
          status: true,
          expiresAt: true,
          respondedAt: true,
          createdAt: true,
          rider: { select: { userId: true } },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!order) {
    throw new AppError('Order not found', 404);
  }

  const isAuthorized =
    user.role === 'ADMIN' ||
    (user.role === 'CUSTOMER' && order.customerId === user.id) ||
    (user.role === 'RESTAURANT' && order.restaurant.ownerId === user.id) ||
    (user.role === 'RIDER' &&
      (order.rider?.userId === user.id ||
        order.dispatchOffers.some((o) => o.rider.userId === user.id)));

  if (!isAuthorized) {
    throw new AppError(
      'You do not have permission to view dispatch status for this order',
      403,
    );
  }

  const visibleOffers =
    user.role === 'RIDER'
      ? order.dispatchOffers.filter((o) => o.rider.userId === user.id)
      : order.dispatchOffers;

  const activeOffer = visibleOffers.find(
    (offer) => offer.status === 'PENDING' && offer.expiresAt > new Date(),
  );

  return {
    orderId: order.id,
    orderStatus: order.status,
    assignedRiderId: order.riderId,
    activeOffer: activeOffer
      ? {
          id: activeOffer.id,
          riderId: activeOffer.riderId,
          status: activeOffer.status,
          expiresAt: activeOffer.expiresAt,
        }
      : null,
    offers: visibleOffers.map((offer) => ({
      id: offer.id,
      riderId: offer.riderId,
      status: offer.status,
      expiresAt: offer.expiresAt,
      respondedAt: offer.respondedAt,
      createdAt: offer.createdAt,
    })),
  };
};
