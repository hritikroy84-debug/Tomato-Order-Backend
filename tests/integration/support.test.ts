import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { getRiderLocationFromCache } from '../../src/services/locationCache.service';
import { classifyDelayReason } from '../../src/services/supportAi.service';
import type { SupportOrderContext } from '../../src/services/supportData.service';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    order: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    $queryRaw: jest.fn(),
  },
}));

jest.mock('../../src/services/locationCache.service', () => ({
  getRiderLocationFromCache: jest.fn(),
}));

const mockedPrisma = prisma as unknown as {
  order: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
  };
  $queryRaw: jest.Mock;
};
const mockedGetCache = getRiderLocationFromCache as jest.Mock;

const TEST_SECRET = 'test-only-support-jwt-secret';
const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const RIDER_ID = '44444444-4444-4444-8444-444444444444';

const tokenFor = (sub: string, role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN') =>
  jwt.sign({ sub, role }, TEST_SECRET, { expiresIn: '1h' });

describe('POST /api/support/ask', () => {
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

  it('answers using actual database order/payment data and rule_based_fallback mode', async () => {
    const now = new Date();
    mockedPrisma.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      customerId: CUSTOMER_ID,
      status: 'READY',
      total: new Prisma.Decimal('499.00'),
      deliveryLatitude: 12.9716,
      deliveryLongitude: 77.5946,
      createdAt: now,
      updatedAt: now,
      restaurant: { name: 'Spice Route', latitude: 12.9784, longitude: 77.6408 },
      payments: [{ status: 'CAPTURED', amount: new Prisma.Decimal('499.00') }],
      dispatchOffers: [{ status: 'EXPIRED' }],
      rider: null,
    });

    const response = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
      .send({
        question: 'Where is my order?',
        orderId: ORDER_ID,
      });

    expect(response.status).toBe(200);
    expect(response.body.mode).toBe('rule_based_fallback');
    expect(response.body.delayReason).toBe('RIDER_ASSIGNMENT_DELAY');
    expect(response.body.data.status).toBe('READY');
    expect(response.body.data.paymentStatus).toBe('CAPTURED');
    expect(response.body.answer).toContain('Spice Route');
    expect(response.body.answer).toContain('READY');
  });

  it('prevents customer from accessing another customer order (403)', async () => {
    mockedPrisma.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      customerId: OTHER_CUSTOMER_ID,
      status: 'PLACED',
      total: new Prisma.Decimal('300.00'),
      deliveryLatitude: 12.9716,
      deliveryLongitude: 77.5946,
      createdAt: new Date(),
      updatedAt: new Date(),
      restaurant: { name: 'Spice Route', latitude: 12.9784, longitude: 77.6408 },
      payments: [],
      dispatchOffers: [],
      rider: null,
    });

    const response = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
      .send({
        question: 'Where is my order?',
        orderId: ORDER_ID,
      });

    expect(response.status).toBe(403);
  });

  it('returns 404 for unknown orderId', async () => {
    mockedPrisma.order.findUnique.mockResolvedValueOnce(null);

    const response = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
      .send({
        question: 'Where is my order?',
        orderId: ORDER_ID,
      });

    expect(response.status).toBe(404);
  });

  it('reports stale rider location honestly without inventing coordinates', async () => {
    const stale = new Date(Date.now() - 180_000);
    mockedPrisma.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      customerId: CUSTOMER_ID,
      status: 'PICKED_UP',
      total: new Prisma.Decimal('350.00'),
      deliveryLatitude: 12.9716,
      deliveryLongitude: 77.5946,
      createdAt: stale,
      updatedAt: stale,
      restaurant: { name: 'Spice Route', latitude: 12.9784, longitude: 77.6408 },
      payments: [{ status: 'CAPTURED', amount: new Prisma.Decimal('350.00') }],
      dispatchOffers: [{ status: 'ACCEPTED' }],
      rider: { id: RIDER_ID, lastLocationUpdate: stale },
    });
    mockedGetCache.mockResolvedValueOnce(null);
    mockedPrisma.$queryRaw.mockResolvedValueOnce([
      { latitude: 12.975, longitude: 77.61 },
    ]);

    const response = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
      .send({
        question: 'Why is my order late?',
        orderId: ORDER_ID,
      });

    expect(response.status).toBe(200);
    expect(response.body.delayReason).toBe('RIDER_MOVEMENT_DELAY');
    expect(response.body.data.riderLocationAvailable).toBe(false);
    expect(response.body.data.riderLocationStale).toBe(true);
    expect(response.body.answer).toMatch(/stale/i);
  });

  it('rejects client-supplied customerId in body (400)', async () => {
    const response = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
      .send({
        question: 'Where is my order?',
        customerId: OTHER_CUSTOMER_ID,
      });

    expect(response.status).toBe(400);
  });

  it('classifies restaurant preparation delay and unknown delay accurately', () => {
    const now = new Date('2026-01-01T01:00:00.000Z');
    const base: SupportOrderContext = {
      orderId: ORDER_ID,
      status: 'ACCEPTED',
      total: '500',
      createdAt: new Date('2026-01-01T00:30:00.000Z'),
      updatedAt: new Date('2026-01-01T00:35:00.000Z'),
      restaurantName: 'Spice Route',
      payment: null,
      dispatch: { riderAssigned: false, offerCount: 0, latestOfferStatus: null },
      riderLocation: {
        available: false,
        isStale: false,
        latitude: null,
        longitude: null,
        lastLocationUpdate: null,
      },
      eta: null,
    };

    expect(classifyDelayReason(base, 'Why is my order late?', now)).toBe(
      'RESTAURANT_PREPARATION_DELAY',
    );
    expect(
      classifyDelayReason(
        { ...base, updatedAt: new Date('2026-01-01T00:58:00.000Z') },
        'Why is my order late?',
        now,
      ),
    ).toBe('UNKNOWN_DELAY');
  });
});
