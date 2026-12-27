import { getRedisClient } from '../config/redis';

export const RIDER_GEO_KEY = 'riders:locations';
export const RIDER_META_KEY_PREFIX = 'riders:location:meta:';
export const RIDER_LOCATION_TTL_SECONDS = 60;

export interface CachedRiderLocation {
  latitude: number;
  longitude: number;
  updatedAt: string;
}

export interface NearbyCacheCandidate {
  riderId: string;
  distanceKm: number;
}

export interface CacheWriteResult {
  updated: boolean;
  error?: string;
}

const getMetaKey = (riderId: string): string =>
  `${RIDER_META_KEY_PREFIX}${riderId}`;

const ensureConnected = async () => {
  const client = getRedisClient();
  if (!client) {
    return null;
  }

  if (client.status === 'wait') {
    await client.connect();
  }

  return client;
};

export const updateRiderLocationInCache = async (
  riderId: string,
  latitude: number,
  longitude: number,
  updatedAt: Date,
): Promise<CacheWriteResult> => {
  try {
    const client = await ensureConnected();
    if (!client) {
      return { updated: false, error: 'Redis is not configured' };
    }

    const payload: CachedRiderLocation = {
      latitude,
      longitude,
      updatedAt: updatedAt.toISOString(),
    };

    const pipeline = client.pipeline();
    pipeline.geoadd(RIDER_GEO_KEY, longitude, latitude, riderId);
    pipeline.set(
      getMetaKey(riderId),
      JSON.stringify(payload),
      'EX',
      RIDER_LOCATION_TTL_SECONDS,
    );
    await pipeline.exec();

    return { updated: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown Redis error';
    console.warn(`Redis GEO update failed for rider ${riderId}: ${message}`);
    return { updated: false, error: message };
  }
};

export const getRiderLocationFromCache = async (
  riderId: string,
): Promise<CachedRiderLocation | null> => {
  try {
    const client = await ensureConnected();
    if (!client) {
      return null;
    }

    const raw = await client.get(getMetaKey(riderId));
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as CachedRiderLocation;
    if (
      typeof parsed.latitude !== 'number' ||
      typeof parsed.longitude !== 'number' ||
      typeof parsed.updatedAt !== 'string'
    ) {
      return null;
    }

    return parsed;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown Redis error';
    console.warn(`Redis location read failed for rider ${riderId}: ${message}`);
    return null;
  }
};

export const removeRiderFromCache = async (riderId: string): Promise<void> => {
  try {
    const client = await ensureConnected();
    if (!client) {
      return;
    }

    const pipeline = client.pipeline();
    pipeline.zrem(RIDER_GEO_KEY, riderId);
    pipeline.del(getMetaKey(riderId));
    await pipeline.exec();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown Redis error';
    console.warn(`Redis cleanup failed for rider ${riderId}: ${message}`);
  }
};

export const findNearbyRidersInCache = async (
  latitude: number,
  longitude: number,
  radiusKm: number,
): Promise<NearbyCacheCandidate[] | null> => {
  try {
    const client = await ensureConnected();
    if (!client) {
      return null;
    }

    const rawResults = (await client.geosearch(
      RIDER_GEO_KEY,
      'FROMLONLAT',
      longitude,
      latitude,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'WITHDIST',
    )) as [string, string][];

    if (!rawResults || rawResults.length === 0) {
      return [];
    }

    const metaKeys = rawResults.map(([riderId]) => getMetaKey(riderId));
    const metaValues = await client.mget(...metaKeys);

    const activeCandidates: NearbyCacheCandidate[] = [];
    rawResults.forEach(([riderId, distanceStr], index) => {
      // If metadata key expired (>60s without update), exclude the stale rider.
      if (!metaValues[index]) {
        return;
      }

      const distanceKm = Number.parseFloat(distanceStr);
      if (!Number.isNaN(distanceKm)) {
        activeCandidates.push({ riderId, distanceKm });
      }
    });

    return activeCandidates;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown Redis error';
    console.warn(`Redis GEO search failed: ${message}`);
    return null;
  }
};
