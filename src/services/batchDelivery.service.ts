import type { OrderStatus } from '@prisma/client';
import { env } from '../config/env';
import { calculateHaversineDistanceKm } from './eta.service';

export interface BatchOrderCandidate {
  id: string;
  status: OrderStatus;
  riderId: string | null;
  restaurantId: string;
  restaurantLatitude: number;
  restaurantLongitude: number;
  deliveryLatitude: number;
  deliveryLongitude: number;
}

export interface BatchEligibilityResult {
  eligible: boolean;
  reason?: string;
  pickupDistanceKm?: number;
  dropoffDistanceKm?: number;
}

export const evaluateBatchEligibility = (
  primaryOrder: BatchOrderCandidate,
  candidateOrder: BatchOrderCandidate,
  riderCapacity: number,
  riderCurrentLoad: number,
  options?: {
    enabled?: boolean;
    maxOrdersPerRider?: number;
    maxDetourKm?: number;
  },
): BatchEligibilityResult => {
  const enabled = options?.enabled ?? env.batchDeliveryEnabled;
  const maxOrdersPerRider = options?.maxOrdersPerRider ?? env.batchMaxOrdersPerRider;
  const maxDetourKm = options?.maxDetourKm ?? env.batchMaxDetourKm;

  if (!enabled) {
    return { eligible: false, reason: 'Batch delivery is disabled' };
  }

  if (primaryOrder.id === candidateOrder.id) {
    return { eligible: false, reason: 'Cannot batch an order with itself' };
  }

  if (candidateOrder.riderId !== null) {
    return { eligible: false, reason: 'Candidate order is already assigned' };
  }

  if (primaryOrder.status !== 'READY' || candidateOrder.status !== 'READY') {
    return {
      eligible: false,
      reason: 'Both orders must be in READY status for batching',
    };
  }

  const effectiveLimit = Math.min(riderCapacity, maxOrdersPerRider);
  if (riderCurrentLoad >= effectiveLimit) {
    return {
      eligible: false,
      reason: 'Rider has reached maximum batch carrying capacity',
    };
  }

  const pickupDistanceKm = calculateHaversineDistanceKm(
    primaryOrder.restaurantLatitude,
    primaryOrder.restaurantLongitude,
    candidateOrder.restaurantLatitude,
    candidateOrder.restaurantLongitude,
  );

  if (pickupDistanceKm > maxDetourKm) {
    return {
      eligible: false,
      reason: `Pickup distance (${pickupDistanceKm.toFixed(2)} km) exceeds batch limit (${maxDetourKm} km)`,
      pickupDistanceKm,
    };
  }

  const dropoffDistanceKm = calculateHaversineDistanceKm(
    primaryOrder.deliveryLatitude,
    primaryOrder.deliveryLongitude,
    candidateOrder.deliveryLatitude,
    candidateOrder.deliveryLongitude,
  );

  if (dropoffDistanceKm > maxDetourKm) {
    return {
      eligible: false,
      reason: `Dropoff distance (${dropoffDistanceKm.toFixed(2)} km) exceeds batch limit (${maxDetourKm} km)`,
      pickupDistanceKm,
      dropoffDistanceKm,
    };
  }

  return {
    eligible: true,
    pickupDistanceKm: Number(pickupDistanceKm.toFixed(3)),
    dropoffDistanceKm: Number(dropoffDistanceKm.toFixed(3)),
  };
};
