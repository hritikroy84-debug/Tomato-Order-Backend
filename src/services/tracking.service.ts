import { OrderStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import { emitToOrder } from '../sockets/socket';
import type { AuthenticatedUser } from '../types/auth';
import { AppError } from '../utils/AppError';
import { estimateOrderEta, type EtaEstimate } from './eta.service';
import { getRiderLocationFromCache } from './locationCache.service';
import { isRiderStale } from './riderLocation.service';

const TRACKABLE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.READY,
  OrderStatus.PICKED_UP,
];

interface PostGisPointRow {
  latitude: number | null;
  longitude: number | null;
}

export interface TrackingSnapshot {
  orderId: string;
  status: OrderStatus;
  trackingAvailable: boolean;
  riderLocation: {
    latitude: number | null;
    longitude: number | null;
    lastLocationUpdate: Date | null;
    isOnline: boolean;
    isStale: boolean;
  } | null;
  eta: EtaEstimate | null;
  updatedAt: string;
}

const canViewOrderTracking = (
  user: AuthenticatedUser,
  order: {
    customerId: string;
    restaurant: { ownerId: string | null };
    rider: { userId: string } | null;
  },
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

export const getOrderTrackingSnapshot = async (
  orderId: string,
  user: AuthenticatedUser,
): Promise<TrackingSnapshot> => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      customerId: true,
      deliveryLatitude: true,
      deliveryLongitude: true,
      updatedAt: true,
      restaurant: {
        select: {
          ownerId: true,
          latitude: true,
          longitude: true,
        },
      },
      rider: {
        select: {
          id: true,
          userId: true,
          isOnline: true,
          lastLocationUpdate: true,
        },
      },
    },
  });

  if (!order) {
    throw new AppError('Order not found', 404);
  }

  if (!canViewOrderTracking(user, order)) {
    throw new AppError(
      'You do not have permission to track this order',
      403,
    );
  }

  let riderLocation: TrackingSnapshot['riderLocation'] = null;
  let riderLat: number | null = null;
  let riderLng: number | null = null;

  if (order.rider) {
    const cached = await getRiderLocationFromCache(order.rider.id);
    let lastLocationUpdate = order.rider.lastLocationUpdate;

    if (cached) {
      riderLat = cached.latitude;
      riderLng = cached.longitude;
      lastLocationUpdate = new Date(cached.updatedAt);
    } else {
      const rows = await prisma.$queryRaw<PostGisPointRow[]>`
        SELECT
          ST_Y("current_location"::geometry) AS "latitude",
          ST_X("current_location"::geometry) AS "longitude"
        FROM "riders"
        WHERE "id" = ${order.rider.id}::uuid
      `;
      riderLat = rows[0]?.latitude ?? null;
      riderLng = rows[0]?.longitude ?? null;
    }

    const stale = isRiderStale(lastLocationUpdate);
    riderLocation = {
      latitude: riderLat,
      longitude: riderLng,
      lastLocationUpdate,
      isOnline: order.rider.isOnline && !stale,
      isStale: stale,
    };
  }

  const eta = estimateOrderEta({
    orderStatus: order.status,
    deliveryLatitude: order.deliveryLatitude,
    deliveryLongitude: order.deliveryLongitude,
    restaurantLatitude: order.restaurant.latitude,
    restaurantLongitude: order.restaurant.longitude,
    riderLatitude: riderLocation && !riderLocation.isStale ? riderLat : null,
    riderLongitude: riderLocation && !riderLocation.isStale ? riderLng : null,
  });

  const trackingAvailable =
    order.status !== 'DELIVERED' &&
    order.status !== 'CANCELLED' &&
    riderLocation !== null &&
    !riderLocation.isStale &&
    riderLocation.latitude !== null &&
    riderLocation.longitude !== null;

  return {
    orderId: order.id,
    status: order.status,
    trackingAvailable,
    riderLocation,
    eta,
    updatedAt: order.updatedAt.toISOString(),
  };
};

export const broadcastRiderLocationForActiveOrders = async (
  riderId: string,
  latitude: number,
  longitude: number,
  lastLocationUpdate: Date,
): Promise<number> => {
  const activeOrders = await prisma.order.findMany({
    where: {
      riderId,
      status: { in: TRACKABLE_ORDER_STATUSES },
    },
    select: {
      id: true,
      status: true,
      deliveryLatitude: true,
      deliveryLongitude: true,
      restaurant: {
        select: {
          latitude: true,
          longitude: true,
        },
      },
    },
  });

  for (const order of activeOrders) {
    emitToOrder(order.id, 'rider:location', {
      orderId: order.id,
      latitude,
      longitude,
      timestamp: lastLocationUpdate.toISOString(),
    });

    const eta = estimateOrderEta({
      orderStatus: order.status,
      deliveryLatitude: order.deliveryLatitude,
      deliveryLongitude: order.deliveryLongitude,
      restaurantLatitude: order.restaurant.latitude,
      restaurantLongitude: order.restaurant.longitude,
      riderLatitude: latitude,
      riderLongitude: longitude,
      now: lastLocationUpdate,
    });

    if (eta) {
      emitToOrder(order.id, 'order:eta', {
        orderId: order.id,
        ...eta,
      });
    }
  }

  return activeOrders.length;
};
