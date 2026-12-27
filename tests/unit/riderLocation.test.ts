import {
  findNearbyRidersInCache,
  RIDER_GEO_KEY,
  RIDER_LOCATION_TTL_SECONDS,
  updateRiderLocationInCache,
} from '../../src/services/locationCache.service';
import {
  isRiderStale,
  RIDER_OFFLINE_THRESHOLD_MS,
} from '../../src/services/riderLocation.service';

const mockPipeline = {
  geoadd: jest.fn().mockReturnThis(),
  set: jest.fn().mockReturnThis(),
  zrem: jest.fn().mockReturnThis(),
  del: jest.fn().mockReturnThis(),
  exec: jest.fn().mockResolvedValue([]),
};

const mockRedisClient = {
  status: 'ready',
  connect: jest.fn().mockResolvedValue(undefined),
  pipeline: jest.fn(() => mockPipeline),
  geosearch: jest.fn(),
  mget: jest.fn(),
  get: jest.fn(),
};

let currentRedisClient: typeof mockRedisClient | null = mockRedisClient;

jest.mock('../../src/config/redis', () => ({
  getRedisClient: jest.fn(() => currentRedisClient),
}));

describe('Rider location cache & offline detection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    currentRedisClient = mockRedisClient;
  });

  it('inserts rider coordinates into Redis GEO with 60s metadata TTL', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const result = await updateRiderLocationInCache('rider-1', 12.9716, 77.5946, now);

    expect(result).toEqual({ updated: true });
    expect(mockPipeline.geoadd).toHaveBeenCalledWith(
      RIDER_GEO_KEY,
      77.5946,
      12.9716,
      'rider-1',
    );
    expect(mockPipeline.set).toHaveBeenCalledWith(
      'riders:location:meta:rider-1',
      expect.stringContaining('"latitude":12.9716'),
      'EX',
      RIDER_LOCATION_TTL_SECONDS,
    );
    expect(mockPipeline.exec).toHaveBeenCalled();
  });

  it('returns nearby riders from Redis GEO and excludes expired/stale metadata', async () => {
    mockRedisClient.geosearch.mockResolvedValueOnce([
      ['rider-fresh', '1.25'],
      ['rider-stale', '0.80'],
    ]);
    mockRedisClient.mget.mockResolvedValueOnce([
      JSON.stringify({
        latitude: 12.97,
        longitude: 77.59,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      null,
    ]);

    const results = await findNearbyRidersInCache(12.9716, 77.5946, 5);

    expect(results).toEqual([{ riderId: 'rider-fresh', distanceKm: 1.25 }]);
  });

  it('handles unavailable Redis safely without throwing', async () => {
    currentRedisClient = null;

    const writeResult = await updateRiderLocationInCache(
      'rider-1',
      12.9716,
      77.5946,
      new Date(),
    );
    expect(writeResult.updated).toBe(false);
    expect(writeResult.error).toMatch(/not configured/i);

    const searchResult = await findNearbyRidersInCache(12.9716, 77.5946, 5);
    expect(searchResult).toBeNull();
  });

  it('marks rider stale after 60 seconds without a location update', () => {
    const base = new Date('2026-01-01T00:00:00.000Z');
    const withinWindow = new Date(base.getTime() + RIDER_OFFLINE_THRESHOLD_MS - 1000);
    const pastWindow = new Date(base.getTime() + RIDER_OFFLINE_THRESHOLD_MS + 1000);

    expect(isRiderStale(null, base)).toBe(true);
    expect(isRiderStale(base, withinWindow)).toBe(false);
    expect(isRiderStale(base, pastWindow)).toBe(true);
  });
});
