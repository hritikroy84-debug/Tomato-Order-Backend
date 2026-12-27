import type {
  DispatchOfferStatus,
  OrderStatus,
  PaymentStatus,
} from '@prisma/client';
import { prisma } from '../config/prisma';
import { AppError } from '../utils/AppError';
import { estimateOrderEta, type EtaEstimate } from './eta.service';
import { getRiderLocationFromCache } from './locationCache.service';
import { isRiderStale } from './riderLocation.service';

export interface SupportOrderContext {
  orderId: string;
  status: OrderStatus;
  total: string;
  createdAt: Date;
  updatedAt: Date;
  restaurantName: string;
  payment: {
    status: PaymentStatus;
    amount: string;
  } | null;
  dispatch: {
    riderAssigned: boolean;
    offerCount: number;
    latestOfferStatus: DispatchOfferStatus | null;
  };
  riderLocation: {
    available: boolean;
    isStale: boolean;
    latitude: number | null;
    longitude: number | null;
    lastLocationUpdate: Date | null;
  };
  eta: EtaEstimate | null;
}

interface PostGisPointRow {
  latitude: number | null;
  longitude: number | null;
}

export const getCustomerOrderSupportContext = async (
  customerId: string,
  orderId?: string,
): Promise<SupportOrderContext | null> => {
  const selectFields = {
    id: true,
    customerId: true,
    status: true,
    total: true,
    deliveryLatitude: true,
    deliveryLongitude: true,
    createdAt: true,
    updatedAt: true,
    restaurant: {
      select: {
        name: true,
        latitude: true,
        longitude: true,
      },
    },
    payments: {
      select: {
        status: true,
        amount: true,
      },
      orderBy: { createdAt: 'desc' as const },
      take: 1,
    },
    dispatchOffers: {
      select: {
        status: true,
      },
      orderBy: { createdAt: 'desc' as const },
    },
    rider: {
      select: {
        id: true,
        lastLocationUpdate: true,
      },
    },
  } as const;

  const order = orderId
    ? await prisma.order.findUnique({
        where: { id: orderId },
        select: selectFields,
      })
    : await prisma.order.findFirst({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        select: selectFields,
      });

  if (!order) {
    if (orderId) {
      throw new AppError('Order not found', 404);
    }
    return null;
  }

  if (order.customerId !== customerId) {
    throw new AppError(
      'You do not have permission to access support details for this order',
      403,
    );
  }

  let riderLat: number | null = null;
  let riderLng: number | null = null;
  let lastLocationUpdate: Date | null = null;
  let isStale = true;

  if (order.rider) {
    const cached = await getRiderLocationFromCache(order.rider.id);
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
      lastLocationUpdate = order.rider.lastLocationUpdate;
    }

    isStale = isRiderStale(lastLocationUpdate);
  }

  const locationAvailable =
    order.rider !== null &&
    !isStale &&
    riderLat !== null &&
    riderLng !== null;

  const eta = estimateOrderEta({
    orderStatus: order.status,
    deliveryLatitude: order.deliveryLatitude,
    deliveryLongitude: order.deliveryLongitude,
    restaurantLatitude: order.restaurant.latitude,
    restaurantLongitude: order.restaurant.longitude,
    riderLatitude: locationAvailable ? riderLat : null,
    riderLongitude: locationAvailable ? riderLng : null,
  });

  const latestPayment = order.payments[0] ?? null;

  return {
    orderId: order.id,
    status: order.status,
    total: order.total.toString(),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    restaurantName: order.restaurant.name,
    payment: latestPayment
      ? {
          status: latestPayment.status,
          amount: latestPayment.amount.toString(),
        }
      : null,
    dispatch: {
      riderAssigned: order.rider !== null,
      offerCount: order.dispatchOffers.length,
      latestOfferStatus: order.dispatchOffers[0]?.status ?? null,
    },
    riderLocation: {
      available: locationAvailable,
      isStale: order.rider !== null ? isStale : false,
      latitude: locationAvailable ? riderLat : null,
      longitude: locationAvailable ? riderLng : null,
      lastLocationUpdate,
    },
    eta,
  };
};
