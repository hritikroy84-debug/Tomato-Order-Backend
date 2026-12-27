import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { getRiderLocationFromCache } from '../../src/services/locationCache.service';
import { broadcastRiderLocationForActiveOrders } from '../../src/services/tracking.service';
import { emitToOrder, getOrderRoom, getUserRoom } from '../../src/sockets/socket';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    order: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
  },
}));

jest.mock('../../src/services/locationCache.service', () => ({
  getRiderLocationFromCache: jest.fn(),
  updateRiderLocationInCache: jest.fn(),
  findNearbyRidersInCache: jest.fn(),
  removeRiderFromCache: jest.fn(),
}));

jest.mock('../../src/sockets/socket', () => ({
  emitToOrder: jest.fn(),
  emitToUser: jest.fn(),
  getOrderRoom: (orderId: string) => `order:${orderId}`,
  getUserRoom: (userId: string) => `user:${userId}`,
}));

const mockedPrisma = prisma as unknown as {
  order: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
  };
  $queryRaw: jest.Mock;
};

const mockedGetCache = getRiderLocationFromCache as jest.Mock;
const mockedEmitToOrder = emitToOrder as jest.Mock;

const TEST_SECRET = 'test-only-tracking-jwt-secret';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ORDER_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CUSTOMER_ID = '44444444-4444-4444-8444-444444444444';
const RIDER_ID = '55555555-5555-4555-8555-555555555555';
const RIDER_USER_ID = '66666666-6666-4666-8666-666666666666';

const tokenFor = (sub: string, role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN') =>
  jwt.sign({ sub, role }, TEST_SECRET, { expiresIn: '1h' });

describe('Order Tracking API & Real-time Broadcasting', () => {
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

  describe('GET /api/orders/:id/tracking', () => {
    it('returns live tracking snapshot and ETA to owning customer', async () => {
      const now = new Date();
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'PICKED_UP',
        customerId: CUSTOMER_ID,
        deliveryLatitude: 12.9716,
        deliveryLongitude: 77.5946,
        updatedAt: now,
        restaurant: { ownerId: 'rest-owner', latitude: 12.9784, longitude: 77.6408 },
        rider: { id: RIDER_ID, userId: RIDER_USER_ID, isOnline: true, lastLocationUpdate: now },
      });
      mockedGetCache.mockResolvedValueOnce({
        latitude: 12.975,
        longitude: 77.61,
        updatedAt: now.toISOString(),
      });

      const response = await request(app)
        .get(`/api/orders/${ORDER_ID}/tracking`)
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(200);
      expect(response.body.tracking.orderId).toBe(ORDER_ID);
      expect(response.body.tracking.trackingAvailable).toBe(true);
      expect(response.body.tracking.riderLocation.isStale).toBe(false);
      expect(response.body.tracking.eta.distanceType).toBe('straight_line_estimate');
    });

    it('rejects unauthorized customer tracking access with 403', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'PICKED_UP',
        customerId: CUSTOMER_ID,
        deliveryLatitude: 12.9716,
        deliveryLongitude: 77.5946,
        updatedAt: new Date(),
        restaurant: { ownerId: 'rest-owner', latitude: 12.9784, longitude: 77.6408 },
        rider: null,
      });

      const response = await request(app)
        .get(`/api/orders/${ORDER_ID}/tracking`)
        .set('Authorization', `Bearer ${tokenFor(OTHER_CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(403);
    });

    it('reports trackingAvailable=false when rider location is stale (>60s)', async () => {
      const stale = new Date(Date.now() - 120_000);
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'PICKED_UP',
        customerId: CUSTOMER_ID,
        deliveryLatitude: 12.9716,
        deliveryLongitude: 77.5946,
        updatedAt: stale,
        restaurant: { ownerId: 'rest-owner', latitude: 12.9784, longitude: 77.6408 },
        rider: { id: RIDER_ID, userId: RIDER_USER_ID, isOnline: true, lastLocationUpdate: stale },
      });
      mockedGetCache.mockResolvedValueOnce(null);
      mockedPrisma.$queryRaw.mockResolvedValueOnce([
        { latitude: 12.975, longitude: 77.61 },
      ]);

      const response = await request(app)
        .get(`/api/orders/${ORDER_ID}/tracking`)
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(200);
      expect(response.body.tracking.riderLocation.isStale).toBe(true);
      expect(response.body.tracking.trackingAvailable).toBe(false);
    });
  });

  describe('room isolation and rider location broadcasting', () => {
    it('broadcasts rider:location and order:eta only to assigned active order rooms', async () => {
      const now = new Date('2026-01-01T00:00:00.000Z');
      mockedPrisma.order.findMany.mockResolvedValueOnce([
        {
          id: ORDER_ID,
          status: 'PICKED_UP',
          deliveryLatitude: 12.9716,
          deliveryLongitude: 77.5946,
          restaurant: { latitude: 12.9784, longitude: 77.6408 },
        },
      ]);

      const count = await broadcastRiderLocationForActiveOrders(
        RIDER_ID,
        12.975,
        77.61,
        now,
      );

      expect(count).toBe(1);
      expect(mockedEmitToOrder).toHaveBeenCalledWith(
        ORDER_ID,
        'rider:location',
        expect.objectContaining({
          orderId: ORDER_ID,
          latitude: 12.975,
          longitude: 77.61,
          timestamp: now.toISOString(),
        }),
      );
      expect(mockedEmitToOrder).toHaveBeenCalledWith(
        ORDER_ID,
        'order:eta',
        expect.objectContaining({
          orderId: ORDER_ID,
          distanceType: 'straight_line_estimate',
        }),
      );
      expect(mockedEmitToOrder).not.toHaveBeenCalledWith(
        OTHER_ORDER_ID,
        expect.anything(),
        expect.anything(),
      );
      expect(getOrderRoom(ORDER_ID)).toBe(`order:${ORDER_ID}`);
      expect(getUserRoom(CUSTOMER_ID)).toBe(`user:${CUSTOMER_ID}`);
    });
  });
});
