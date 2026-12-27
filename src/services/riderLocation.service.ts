import { OrderStatus } from '@prisma/client';
import { prisma } from '../config/prisma';
import type { AuthenticatedUser } from '../types/auth';
import { AppError } from '../utils/AppError';
import type { UpdateRiderLocationInput } from '../validators/rider.validator';
import {
  findNearbyRidersInCache,
  getRiderLocationFromCache,
  updateRiderLocationInCache,
} from './locationCache.service';
import { broadcastRiderLocationForActiveOrders } from './tracking.service';

export const RIDER_OFFLINE_THRESHOLD_MS = 60_000;
export const DEFAULT_NEARBY_LIMIT = 20;

const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PLACED,
  OrderStatus.ACCEPTED,
  OrderStatus.READY,
  OrderStatus.PICKED_UP,
];

export const isRiderStale = (
  lastLocationUpdate: Date | null,
  now: Date = new Date(),
): boolean => {
  if (!lastLocationUpdate) {
    return true;
  }
  return now.getTime() - lastLocationUpdate.getTime() > RIDER_OFFLINE_THRESHOLD_MS;
};

interface PostGisPointRow {
  latitude: number | null;
  longitude: number | null;
}

interface NearbyPostGisRow {
  riderId: string;
  distanceKm: number;
  lastLocationUpdate: Date | null;
  isAvailable: boolean;
}

export interface NearbyRiderResult {
  riderId: string;
  distanceKm: number;
  lastLocationUpdate: Date | null;
  isAvailable: boolean;
}

export const updateRiderLocation = async (
  userId: string,
  input: UpdateRiderLocationInput,
) => {
  const rider = await prisma.rider.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!rider) {
    throw new AppError('Rider profile not found for authenticated user', 404);
  }

  const now = new Date();

  // Persist authoritative geographical point in PostGIS (SRID 4326)
  await prisma.$executeRaw`
    UPDATE "riders"
    SET
      "current_location" = ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography,
      "last_location_update" = ${now},
      "is_online" = true,
      "updated_at" = ${now}
    WHERE "id" = ${rider.id}::uuid
  `;

  // Update Redis GEO cache for fast live lookups; do not silently mask failures
  const cacheResult = await updateRiderLocationInCache(
    rider.id,
    input.latitude,
    input.longitude,
    now,
  );

  // Non-blocking broadcast of rider:location and recalculated order:eta to active order rooms
  void broadcastRiderLocationForActiveOrders(
    rider.id,
    input.latitude,
    input.longitude,
    now,
  ).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Unknown broadcast error';
    console.warn(`Failed to broadcast rider location for ${rider.id}: ${message}`);
  });

  return {
    riderId: rider.id,
    latitude: input.latitude,
    longitude: input.longitude,
    lastLocationUpdate: now,
    isOnline: true,
    cacheSynced: cacheResult.updated,
    ...(cacheResult.error ? { cacheWarning: cacheResult.error } : {}),
  };
};

const canViewRiderLocation = async (
  riderId: string,
  riderUserId: string,
  user: AuthenticatedUser,
): Promise<boolean> => {
  if (user.role === 'ADMIN') {
    return true;
  }

  if (user.role === 'RIDER') {
    return riderUserId === user.id;
  }

  if (user.role === 'CUSTOMER') {
    const activeOrder = await prisma.order.findFirst({
      where: {
        riderId,
        customerId: user.id,
        status: { in: ACTIVE_ORDER_STATUSES },
      },
      select: { id: true },
    });
    return activeOrder !== null;
  }

  if (user.role === 'RESTAURANT') {
    const assignedOrder = await prisma.order.findFirst({
      where: {
        riderId,
        restaurant: { ownerId: user.id },
        status: { in: ACTIVE_ORDER_STATUSES },
      },
      select: { id: true },
    });
    return assignedOrder !== null;
  }

  return false;
};

export const getRiderLocation = async (
  riderId: string,
  user: AuthenticatedUser,
) => {
  const rider = await prisma.rider.findUnique({
    where: { id: riderId },
    select: {
      id: true,
      userId: true,
      isOnline: true,
      isAvailable: true,
      lastLocationUpdate: true,
    },
  });

  if (!rider) {
    throw new AppError('Rider not found', 404);
  }

  const authorized = await canViewRiderLocation(rider.id, rider.userId, user);
  if (!authorized) {
    throw new AppError(
      'You do not have permission to view this rider location',
      403,
    );
  }

  const cached = await getRiderLocationFromCache(rider.id);
  let latitude: number | null = cached?.latitude ?? null;
  let longitude: number | null = cached?.longitude ?? null;
  let lastLocationUpdate: Date | null = cached?.updatedAt
    ? new Date(cached.updatedAt)
    : rider.lastLocationUpdate;

  if (latitude === null || longitude === null) {
    const rows = await prisma.$queryRaw<PostGisPointRow[]>`
      SELECT
        ST_Y("current_location"::geometry) AS "latitude",
        ST_X("current_location"::geometry) AS "longitude"
      FROM "riders"
      WHERE "id" = ${rider.id}::uuid
    `;
    const point = rows[0];
    latitude = point?.latitude ?? null;
    longitude = point?.longitude ?? null;
    lastLocationUpdate = rider.lastLocationUpdate;
  }

  const isStale = isRiderStale(lastLocationUpdate);

  return {
    riderId: rider.id,
    latitude,
    longitude,
    lastLocationUpdate,
    isOnline: rider.isOnline && !isStale,
    isAvailable: rider.isAvailable && !isStale,
    isStale,
    source: cached ? 'redis' : 'postgis',
  };
};

export const findNearbyRiders = async (
  latitude: number,
  longitude: number,
  radiusKm: number,
): Promise<{
  riders: NearbyRiderResult[];
  source: 'redis' | 'postgis';
  radiusKm: number;
}> => {
  const now = new Date();
  const cutoff = new Date(now.getTime() - RIDER_OFFLINE_THRESHOLD_MS);

  // Fast path: Redis GEO
  const cacheCandidates = await findNearbyRidersInCache(
    latitude,
    longitude,
    radiusKm,
  );

  if (cacheCandidates !== null && cacheCandidates.length > 0) {
    const candidateIds = cacheCandidates.map((c) => c.riderId);
    const activeRiders = await prisma.rider.findMany({
      where: {
        id: { in: candidateIds },
        isOnline: true,
        isAvailable: true,
        lastLocationUpdate: { gte: cutoff },
      },
      select: {
        id: true,
        capacity: true,
        currentLoad: true,
        isAvailable: true,
        lastLocationUpdate: true,
      },
    });

    const riderMap = new Map(
      activeRiders
        .filter((r) => r.currentLoad < r.capacity)
        .map((r) => [r.id, r]),
    );

    const riders: NearbyRiderResult[] = [];
    for (const candidate of cacheCandidates) {
      const record = riderMap.get(candidate.riderId);
      if (!record) {
        continue;
      }
      riders.push({
        riderId: record.id,
        distanceKm: Number(candidate.distanceKm.toFixed(3)),
        lastLocationUpdate: record.lastLocationUpdate,
        isAvailable: record.isAvailable,
      });
    }

    return {
      riders: riders.slice(0, DEFAULT_NEARBY_LIMIT),
      source: 'redis',
      radiusKm,
    };
  }

  // Fallback path: authoritative PostGIS ST_DWithin query (uses GiST index)
  const radiusMeters = radiusKm * 1000;
  const rows = await prisma.$queryRaw<NearbyPostGisRow[]>`
    SELECT
      r."id" AS "riderId",
      ST_Distance(
        r."current_location",
        ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography
      ) / 1000.0 AS "distanceKm",
      r."last_location_update" AS "lastLocationUpdate",
      r."is_available" AS "isAvailable"
    FROM "riders" r
    WHERE
      r."current_location" IS NOT NULL
      AND r."is_online" = true
      AND r."is_available" = true
      AND r."current_load" < r."capacity"
      AND r."last_location_update" >= ${cutoff}
      AND ST_DWithin(
        r."current_location",
        ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography,
        ${radiusMeters}
      )
    ORDER BY "distanceKm" ASC
    LIMIT ${DEFAULT_NEARBY_LIMIT}
  `;

  return {
    riders: rows.map((row) => ({
      riderId: row.riderId,
      distanceKm: Number(Number(row.distanceKm).toFixed(3)),
      lastLocationUpdate: row.lastLocationUpdate,
      isAvailable: row.isAvailable,
    })),
    source: 'postgis',
    radiusKm,
  };
};
