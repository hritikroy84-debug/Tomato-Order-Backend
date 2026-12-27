import { prisma } from '../config/prisma';
import { removeRiderFromCache } from '../services/locationCache.service';
import { RIDER_OFFLINE_THRESHOLD_MS } from '../services/riderLocation.service';

export const DEFAULT_CLEANUP_INTERVAL_MS = 30_000;

let monitorTimer: NodeJS.Timeout | null = null;

export const markStaleRidersOffline = async (
  now: Date = new Date(),
): Promise<number> => {
  const cutoff = new Date(now.getTime() - RIDER_OFFLINE_THRESHOLD_MS);

  const staleRiders = await prisma.rider.findMany({
    where: {
      isOnline: true,
      OR: [
        { lastLocationUpdate: null },
        { lastLocationUpdate: { lt: cutoff } },
      ],
    },
    select: { id: true },
  });

  if (staleRiders.length === 0) {
    return 0;
  }

  const staleIds = staleRiders.map((rider) => rider.id);

  await prisma.rider.updateMany({
    where: {
      id: { in: staleIds },
      isOnline: true,
    },
    data: {
      isOnline: false,
      isAvailable: false,
    },
  });

  await Promise.all(staleIds.map((id) => removeRiderFromCache(id)));

  return staleIds.length;
};

export const startOfflineRiderMonitor = (
  intervalMs: number = DEFAULT_CLEANUP_INTERVAL_MS,
): void => {
  if (monitorTimer) {
    return;
  }

  monitorTimer = setInterval(() => {
    void markStaleRidersOffline().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Unknown error';
      console.error(`Offline rider detection failed: ${message}`);
    });
  }, intervalMs);

  monitorTimer.unref();
};

export const stopOfflineRiderMonitor = (): void => {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
};
