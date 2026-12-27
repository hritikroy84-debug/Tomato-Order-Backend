import type { OrderStatus } from '@prisma/client';
import { env } from '../config/env';

const EARTH_RADIUS_KM = 6371;
const HANDOVER_BUFFER_MINUTES = 2;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

/**
 * Computes straight-line great-circle distance using the Haversine formula.
 * NOTE: This is NOT road-network distance.
 */
export const calculateHaversineDistanceKm = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number => {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
};

export interface EtaInput {
  orderStatus: OrderStatus;
  deliveryLatitude: number;
  deliveryLongitude: number;
  restaurantLatitude: number;
  restaurantLongitude: number;
  riderLatitude: number | null;
  riderLongitude: number | null;
  now?: Date;
}

export interface EtaEstimate {
  estimatedMinutes: number;
  estimatedArrivalAt: string;
  distanceKm: number;
  distanceType: 'straight_line_estimate';
  speedKmh: number;
  prepBufferMinutes: number;
}

const getPrepBufferMinutes = (status: OrderStatus): number => {
  switch (status) {
    case 'PLACED':
    case 'ACCEPTED':
      return env.etaPrepBufferMinutes;
    case 'READY':
      return 3;
    case 'PICKED_UP':
    default:
      return 0;
  }
};

export const estimateOrderEta = (input: EtaInput): EtaEstimate | null => {
  if (input.orderStatus === 'DELIVERED' || input.orderStatus === 'CANCELLED') {
    return null;
  }

  const now = input.now ?? new Date();
  const speedKmh = env.etaAvgSpeedKmh;
  const prepBufferMinutes = getPrepBufferMinutes(input.orderStatus);

  let distanceKm: number;
  const hasRiderCoords =
    input.riderLatitude !== null && input.riderLongitude !== null;

  if (hasRiderCoords && input.orderStatus === 'PICKED_UP') {
    distanceKm = calculateHaversineDistanceKm(
      input.riderLatitude as number,
      input.riderLongitude as number,
      input.deliveryLatitude,
      input.deliveryLongitude,
    );
  } else if (hasRiderCoords) {
    const toRestaurantKm = calculateHaversineDistanceKm(
      input.riderLatitude as number,
      input.riderLongitude as number,
      input.restaurantLatitude,
      input.restaurantLongitude,
    );
    const toCustomerKm = calculateHaversineDistanceKm(
      input.restaurantLatitude,
      input.restaurantLongitude,
      input.deliveryLatitude,
      input.deliveryLongitude,
    );
    distanceKm = toRestaurantKm + toCustomerKm;
  } else {
    distanceKm = calculateHaversineDistanceKm(
      input.restaurantLatitude,
      input.restaurantLongitude,
      input.deliveryLatitude,
      input.deliveryLongitude,
    );
  }

  const travelMinutes = (distanceKm / speedKmh) * 60;
  const estimatedMinutes = Math.max(
    1,
    Math.ceil(travelMinutes + prepBufferMinutes + HANDOVER_BUFFER_MINUTES),
  );

  const estimatedArrivalAt = new Date(
    now.getTime() + estimatedMinutes * 60_000,
  ).toISOString();

  return {
    estimatedMinutes,
    estimatedArrivalAt,
    distanceKm: Number(distanceKm.toFixed(3)),
    distanceType: 'straight_line_estimate',
    speedKmh,
    prepBufferMinutes,
  };
};
