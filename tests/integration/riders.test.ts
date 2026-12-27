import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';
import {
  findNearbyRidersInCache,
  getRiderLocationFromCache,
  updateRiderLocationInCache,
} from '../../src/services/locationCache.service';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    rider: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    order: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
  },
}));

jest.mock('../../src/services/locationCache.service', () => ({
  updateRiderLocationInCache: jest.fn(),
  getRiderLocationFromCache: jest.fn(),
  removeRiderFromCache: jest.fn(),
  findNearbyRidersInCache: jest.fn(),
}));

const mockedPrisma = prisma as unknown as {
  rider: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    updateMany: jest.Mock;
  };
  order: {
    findFirst: jest.Mock;
  };
  $executeRaw: jest.Mock;
  $queryRaw: jest.Mock;
};

const mockedUpdateCache = updateRiderLocationInCache as jest.Mock;
const mockedGetCache = getRiderLocationFromCache as jest.Mock;
const mockedFindNearbyCache = findNearbyRidersInCache as jest.Mock;

const TEST_SECRET = 'test-only-rider-location-secret';
const RIDER_USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_RIDER_USER_ID = '22222222-2222-4222-8222-222222222222';
const RIDER_ID = '33333333-3333-4333-8333-333333333333';
const ADMIN_USER_ID = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_USER_ID = '55555555-5555-4555-8555-555555555555';

const tokenFor = (sub: string, role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN') =>
  jwt.sign({ sub, role }, TEST_SECRET, { expiresIn: '1h' });

describe('Rider Location API', () => {
  const originalSecret = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = TEST_SECRET;
  });

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = originalSecret;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/riders/location', () => {
    it('accepts valid location update, writes PostGIS and Redis GEO', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({ id: RIDER_ID });
      mockedPrisma.$executeRaw.mockResolvedValueOnce(1);
      mockedUpdateCache.mockResolvedValueOnce({ updated: true });

      const response = await request(app)
        .post('/api/riders/location')
        .set('Authorization', `Bearer ${tokenFor(RIDER_USER_ID, 'RIDER')}`)
        .send({ latitude: 12.9716, longitude: 77.5946 });

      expect(response.status).toBe(200);
      expect(response.body.location.riderId).toBe(RIDER_ID);
      expect(response.body.location.cacheSynced).toBe(true);
      expect(mockedPrisma.$executeRaw).toHaveBeenCalledTimes(1);
      expect(mockedUpdateCache).toHaveBeenCalledWith(
        RIDER_ID,
        12.9716,
        77.5946,
        expect.any(Date),
      );
    });

    it('rejects invalid latitude/longitude ranges with 400', async () => {
      const response = await request(app)
        .post('/api/riders/location')
        .set('Authorization', `Bearer ${tokenFor(RIDER_USER_ID, 'RIDER')}`)
        .send({ latitude: 95, longitude: 77.5946 });

      expect(response.status).toBe(400);
      expect(mockedPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('rejects client-supplied riderId in body (enforces identity)', async () => {
      const response = await request(app)
        .post('/api/riders/location')
        .set('Authorization', `Bearer ${tokenFor(RIDER_USER_ID, 'RIDER')}`)
        .send({
          riderId: RIDER_ID,
          latitude: 12.9716,
          longitude: 77.5946,
        });

      expect(response.status).toBe(400);
      expect(mockedPrisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('rejects non-RIDER role with 403', async () => {
      const response = await request(app)
        .post('/api/riders/location')
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_USER_ID, 'CUSTOMER')}`)
        .send({ latitude: 12.9716, longitude: 77.5946 });

      expect(response.status).toBe(403);
    });

    it('reports cacheSynced=false when Redis is unavailable without failing PostGIS write', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({ id: RIDER_ID });
      mockedPrisma.$executeRaw.mockResolvedValueOnce(1);
      mockedUpdateCache.mockResolvedValueOnce({
        updated: false,
        error: 'Redis connection refused',
      });

      const response = await request(app)
        .post('/api/riders/location')
        .set('Authorization', `Bearer ${tokenFor(RIDER_USER_ID, 'RIDER')}`)
        .send({ latitude: 12.9716, longitude: 77.5946 });

      expect(response.status).toBe(200);
      expect(response.body.location.cacheSynced).toBe(false);
      expect(response.body.location.cacheWarning).toBe('Redis connection refused');
    });
  });

  describe('GET /api/riders/location/:riderId', () => {
    it('prevents another rider from viewing someone else location (403)', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_ID,
        userId: RIDER_USER_ID,
        isOnline: true,
        isAvailable: true,
        lastLocationUpdate: new Date(),
      });

      const response = await request(app)
        .get(`/api/riders/location/${RIDER_ID}`)
        .set('Authorization', `Bearer ${tokenFor(OTHER_RIDER_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(403);
    });

    it('marks rider offline/stale if lastLocationUpdate is older than 60s', async () => {
      const staleTime = new Date(Date.now() - 120_000);
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_ID,
        userId: RIDER_USER_ID,
        isOnline: true,
        isAvailable: true,
        lastLocationUpdate: staleTime,
      });
      mockedGetCache.mockResolvedValueOnce(null);
      mockedPrisma.$queryRaw.mockResolvedValueOnce([
        { latitude: 12.9716, longitude: 77.5946 },
      ]);

      const response = await request(app)
        .get(`/api/riders/location/${RIDER_ID}`)
        .set('Authorization', `Bearer ${tokenFor(RIDER_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(200);
      expect(response.body.location.isStale).toBe(true);
      expect(response.body.location.isOnline).toBe(false);
      expect(response.body.location.source).toBe('postgis');
    });
  });

  describe('GET /api/riders/nearby', () => {
    it('falls back to PostGIS ST_DWithin query when Redis is unavailable', async () => {
      mockedFindNearbyCache.mockResolvedValueOnce(null);
      mockedPrisma.$queryRaw.mockResolvedValueOnce([
        {
          riderId: RIDER_ID,
          distanceKm: 1.4567,
          lastLocationUpdate: new Date(),
          isAvailable: true,
        },
      ]);

      const response = await request(app)
        .get('/api/riders/nearby?latitude=12.9716&longitude=77.5946&radius=5')
        .set('Authorization', `Bearer ${tokenFor(ADMIN_USER_ID, 'ADMIN')}`);

      expect(response.status).toBe(200);
      expect(response.body.source).toBe('postgis');
      expect(response.body.riders).toHaveLength(1);
      expect(response.body.riders[0].distanceKm).toBe(1.457);
      expect(mockedPrisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('rejects radius above maximum (25 km) with 400', async () => {
      const response = await request(app)
        .get('/api/riders/nearby?latitude=12.9716&longitude=77.5946&radius=50')
        .set('Authorization', `Bearer ${tokenFor(ADMIN_USER_ID, 'ADMIN')}`);

      expect(response.status).toBe(400);
    });
  });
});
