import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';
import {
  enqueueOfferTimeout,
  enqueueOrderDispatch,
} from '../../src/queues/dispatch.queue';
import {
  handleOfferTimeout,
  processDispatchOrder,
} from '../../src/services/dispatch.service';
import { findNearbyRiders } from '../../src/services/riderLocation.service';

const txMock = {
  order: {
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
  dispatchOffer: {
    findUnique: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  $queryRaw: jest.fn(),
};

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $transaction: jest.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    order: {
      findUnique: jest.fn(),
    },
    rider: {
      findUnique: jest.fn(),
    },
    dispatchOffer: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

jest.mock('../../src/queues/dispatch.queue', () => ({
  enqueueOrderDispatch: jest.fn().mockResolvedValue({ enqueued: true }),
  enqueueOfferTimeout: jest.fn().mockResolvedValue({ enqueued: true }),
}));

jest.mock('../../src/services/riderLocation.service', () => ({
  findNearbyRiders: jest.fn(),
}));

jest.mock('../../src/sockets/socket', () => ({
  emitToUser: jest.fn(),
}));

const mockedPrisma = prisma as unknown as {
  order: { findUnique: jest.Mock };
  rider: { findUnique: jest.Mock };
  dispatchOffer: { findUnique: jest.Mock; updateMany: jest.Mock };
};

const mockedFindNearby = findNearbyRiders as jest.Mock;
const mockedEnqueueDispatch = enqueueOrderDispatch as jest.Mock;
const mockedEnqueueTimeout = enqueueOfferTimeout as jest.Mock;

const TEST_SECRET = 'test-only-dispatch-jwt-secret';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_1_ID = '22222222-2222-4222-8222-222222222222';
const RIDER_1_USER_ID = '33333333-3333-4333-8333-333333333333';
const RIDER_2_ID = '44444444-4444-4444-8444-444444444444';
const RIDER_2_USER_ID = '55555555-5555-4555-8555-555555555555';
const CUSTOMER_USER_ID = '66666666-6666-4666-8666-666666666666';
const OFFER_1_ID = '77777777-7777-4777-8777-777777777777';

const tokenFor = (sub: string, role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN') =>
  jwt.sign({ sub, role }, TEST_SECRET, { expiresIn: '1h' });

describe('Dispatch Engine', () => {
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

  describe('processDispatchOrder', () => {
    it('selects nearest eligible rider, creates offer, and schedules 30s timeout', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'READY',
        riderId: null,
        customerId: CUSTOMER_USER_ID,
        restaurant: { id: 'rest-1', name: 'Spice Route', latitude: 12.97, longitude: 77.59 },
        dispatchOffers: [],
      });
      mockedFindNearby.mockResolvedValueOnce({
        riders: [
          { riderId: RIDER_1_ID, distanceKm: 0.8, lastLocationUpdate: new Date(), isAvailable: true },
          { riderId: RIDER_2_ID, distanceKm: 2.1, lastLocationUpdate: new Date(), isAvailable: true },
        ],
        source: 'redis',
        radiusKm: 5,
      });
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_1_ID,
        userId: RIDER_1_USER_ID,
      });
      txMock.order.findUnique.mockResolvedValueOnce({ status: 'READY', riderId: null });
      txMock.dispatchOffer.create.mockResolvedValueOnce({
        id: OFFER_1_ID,
        riderId: RIDER_1_ID,
        expiresAt: new Date(Date.now() + 30_000),
      });

      const result = await processDispatchOrder(ORDER_ID, 1);

      expect(result.outcome).toBe('OFFER_CREATED');
      expect(result.riderId).toBe(RIDER_1_ID);
      expect(mockedEnqueueTimeout).toHaveBeenCalledWith(ORDER_ID, OFFER_1_ID, 30_000);
    });

    it('is idempotent when an active unexpired offer already exists', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'READY',
        riderId: null,
        customerId: CUSTOMER_USER_ID,
        restaurant: { id: 'rest-1', name: 'Spice Route', latitude: 12.97, longitude: 77.59 },
        dispatchOffers: [
          {
            id: OFFER_1_ID,
            riderId: RIDER_1_ID,
            status: 'PENDING',
            expiresAt: new Date(Date.now() + 20_000),
          },
        ],
      });

      const result = await processDispatchOrder(ORDER_ID, 1);

      expect(result.outcome).toBe('ACTIVE_OFFER_EXISTS');
      expect(mockedFindNearby).not.toHaveBeenCalled();
    });

    it('handles concurrent P2002 offer creation conflict safely across multiple workers', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'READY',
        riderId: null,
        customerId: CUSTOMER_USER_ID,
        restaurant: { id: 'rest-1', name: 'Spice Route', latitude: 12.97, longitude: 77.59 },
        dispatchOffers: [],
      });
      mockedFindNearby.mockResolvedValueOnce({
        riders: [
          { riderId: RIDER_1_ID, distanceKm: 0.8, lastLocationUpdate: new Date(), isAvailable: true },
        ],
        source: 'redis',
        radiusKm: 5,
      });
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_1_ID,
        userId: RIDER_1_USER_ID,
      });
      txMock.order.findUnique.mockResolvedValueOnce({ status: 'READY', riderId: null });
      txMock.dispatchOffer.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      const result = await processDispatchOrder(ORDER_ID, 1);

      expect(result.outcome).toBe('CONCURRENT_OFFER_CONFLICT');
      expect(mockedEnqueueTimeout).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/dispatch/:orderId/accept', () => {
    it('atomically assigns order, increments rider load, and marks offer ACCEPTED', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_1_ID,
        userId: RIDER_1_USER_ID,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([
          { id: ORDER_ID, status: 'READY', rider_id: null, customer_id: CUSTOMER_USER_ID },
        ])
        .mockResolvedValueOnce([{ id: RIDER_1_ID, current_load: 1, capacity: 2 }]);
      txMock.dispatchOffer.findUnique.mockResolvedValueOnce({
        id: OFFER_1_ID,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 25_000),
      });
      txMock.dispatchOffer.updateMany.mockResolvedValueOnce({ count: 1 });
      txMock.order.updateMany.mockResolvedValueOnce({ count: 1 });

      const response = await request(app)
        .post(`/api/dispatch/${ORDER_ID}/accept`)
        .set('Authorization', `Bearer ${tokenFor(RIDER_1_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(200);
      expect(response.body.assignment.status).toBe('ACCEPTED');
      expect(response.body.assignment.currentLoad).toBe(1);
    });

    it('rejects late acceptance after 30s timeout with 409 and marks offer EXPIRED', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_1_ID,
        userId: RIDER_1_USER_ID,
      });
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: ORDER_ID, status: 'READY', rider_id: null, customer_id: CUSTOMER_USER_ID },
      ]);
      txMock.dispatchOffer.findUnique.mockResolvedValueOnce({
        id: OFFER_1_ID,
        status: 'PENDING',
        expiresAt: new Date(Date.now() - 1000),
      });
      txMock.dispatchOffer.updateMany.mockResolvedValueOnce({ count: 1 });

      const response = await request(app)
        .post(`/api/dispatch/${ORDER_ID}/accept`)
        .set('Authorization', `Bearer ${tokenFor(RIDER_1_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/expired/i);
      expect(txMock.order.updateMany).not.toHaveBeenCalled();
    });

    it('rejects simultaneous acceptance when order is already assigned (409)', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_2_ID,
        userId: RIDER_2_USER_ID,
      });
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: ORDER_ID, status: 'READY', rider_id: RIDER_1_ID, customer_id: CUSTOMER_USER_ID },
      ]);

      const response = await request(app)
        .post(`/api/dispatch/${ORDER_ID}/accept`)
        .set('Authorization', `Bearer ${tokenFor(RIDER_2_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/already been assigned/i);
    });

    it('rejects acceptance when rider is at maximum carrying capacity (409)', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({
        id: RIDER_1_ID,
        userId: RIDER_1_USER_ID,
      });
      txMock.$queryRaw
        .mockResolvedValueOnce([
          { id: ORDER_ID, status: 'READY', rider_id: null, customer_id: CUSTOMER_USER_ID },
        ])
        .mockResolvedValueOnce([]); // Conditional capacity UPDATE returned 0 rows
      txMock.dispatchOffer.findUnique.mockResolvedValueOnce({
        id: OFFER_1_ID,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 20_000),
      });

      const response = await request(app)
        .post(`/api/dispatch/${ORDER_ID}/accept`)
        .set('Authorization', `Bearer ${tokenFor(RIDER_1_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/capacity/i);
    });
  });

  describe('POST /api/dispatch/:orderId/reject and timeout', () => {
    it('marks offer REJECTED and schedules next eligible rider lookup', async () => {
      mockedPrisma.rider.findUnique.mockResolvedValueOnce({ id: RIDER_1_ID });
      mockedPrisma.dispatchOffer.findUnique.mockResolvedValueOnce({
        id: OFFER_1_ID,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 20_000),
      });
      mockedPrisma.dispatchOffer.updateMany.mockResolvedValueOnce({ count: 1 });

      const response = await request(app)
        .post(`/api/dispatch/${ORDER_ID}/reject`)
        .set('Authorization', `Bearer ${tokenFor(RIDER_1_USER_ID, 'RIDER')}`);

      expect(response.status).toBe(200);
      expect(response.body.offer.status).toBe('REJECTED');
      expect(mockedEnqueueDispatch).toHaveBeenCalledWith(ORDER_ID, 1);
    });

    it('expires timed-out PENDING offer and schedules next dispatch idempotently', async () => {
      mockedPrisma.dispatchOffer.updateMany.mockResolvedValueOnce({ count: 1 });
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        status: 'READY',
        riderId: null,
      });

      const result = await handleOfferTimeout(ORDER_ID, OFFER_1_ID);

      expect(result).toEqual({ expired: true, nextDispatchScheduled: true });
      expect(mockedEnqueueDispatch).toHaveBeenCalledWith(ORDER_ID, 1);
    });

    it('does nothing if timeout job fires for an already accepted offer', async () => {
      mockedPrisma.dispatchOffer.updateMany.mockResolvedValueOnce({ count: 0 });

      const result = await handleOfferTimeout(ORDER_ID, OFFER_1_ID);

      expect(result).toEqual({ expired: false, nextDispatchScheduled: false });
      expect(mockedEnqueueDispatch).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/dispatch/:orderId/status', () => {
    it('returns dispatch status to authorized customer', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'READY',
        customerId: CUSTOMER_USER_ID,
        riderId: null,
        restaurant: { ownerId: 'rest-owner-1' },
        rider: null,
        dispatchOffers: [
          {
            id: OFFER_1_ID,
            riderId: RIDER_1_ID,
            status: 'PENDING',
            expiresAt: new Date(Date.now() + 25_000),
            respondedAt: null,
            createdAt: new Date(),
            rider: { userId: RIDER_1_USER_ID },
          },
        ],
      });

      const response = await request(app)
        .get(`/api/dispatch/${ORDER_ID}/status`)
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_USER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(200);
      expect(response.body.dispatch.orderId).toBe(ORDER_ID);
      expect(response.body.dispatch.activeOffer.id).toBe(OFFER_1_ID);
    });
  });
});
