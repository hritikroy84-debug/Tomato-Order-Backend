import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';

const txMock = {
  order: {
    findUnique: jest.fn(),
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  restaurant: {
    findUnique: jest.fn(),
  },
};

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $transaction: jest.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    order: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
  },
}));

const mockedPrisma = prisma as unknown as {
  $transaction: jest.Mock;
  order: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    count: jest.Mock;
  };
};

const TEST_SECRET = 'test-only-orders-jwt-secret';
const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const RESTAURANT_OWNER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_RESTAURANT_OWNER_ID = '44444444-4444-4444-8444-444444444444';
const RESTAURANT_ID = '55555555-5555-4555-8555-555555555555';
const ORDER_ID = '66666666-6666-4666-8666-666666666666';

const tokenFor = (sub: string, role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN') =>
  jwt.sign({ sub, role }, TEST_SECRET, { expiresIn: '1h' });

const now = new Date('2026-01-01T00:00:00.000Z');

const sampleOrderSummary = {
  id: ORDER_ID,
  status: 'PLACED' as const,
  total: new Prisma.Decimal('450.50'),
  restaurantId: RESTAURANT_ID,
  deliveryAddress: '221B MG Road, Bengaluru',
  deliveryLatitude: 12.9716,
  deliveryLongitude: 77.5946,
  createdAt: now,
  updatedAt: now,
};

const sampleOrderDetails = {
  ...sampleOrderSummary,
  customerId: CUSTOMER_ID,
  riderId: null,
  idempotencyKey: 'idem-key-1',
  restaurant: {
    id: RESTAURANT_ID,
    ownerId: RESTAURANT_OWNER_ID,
    name: 'Spice Route',
    address: 'Indiranagar, Bengaluru',
    latitude: 12.9784,
    longitude: 77.6408,
  },
  rider: null,
  payments: [],
};

describe('Orders API', () => {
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

  describe('POST /api/orders', () => {
    const validPayload = {
      restaurantId: RESTAURANT_ID,
      deliveryAddress: '221B MG Road, Bengaluru',
      deliveryLatitude: 12.9716,
      deliveryLongitude: 77.5946,
      total: 450.5,
    };

    it('creates a new order with status PLACED for authenticated CUSTOMER', async () => {
      txMock.order.findUnique.mockResolvedValueOnce(null);
      txMock.restaurant.findUnique.mockResolvedValueOnce({ id: RESTAURANT_ID });
      txMock.order.create.mockResolvedValueOnce(sampleOrderSummary);

      const response = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
        .set('Idempotency-Key', 'idem-key-1')
        .send(validPayload);

      expect(response.status).toBe(201);
      expect(response.body.order.id).toBe(ORDER_ID);
      expect(response.body.order.status).toBe('PLACED');
      expect(response.body.order.total).toBe('450.5');
    });

    it('returns original order consistently for duplicate Idempotency-Key', async () => {
      txMock.order.findUnique.mockResolvedValueOnce(sampleOrderSummary);

      const response = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
        .set('Idempotency-Key', 'idem-key-1')
        .send(validPayload);

      expect(response.status).toBe(200);
      expect(response.body.order.id).toBe(ORDER_ID);
      expect(txMock.order.create).not.toHaveBeenCalled();
    });

    it('recovers cleanly on simultaneous duplicate P2002 unique constraint conflict', async () => {
      const uniqueError = new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed',
        { code: 'P2002', clientVersion: '6.19.3' },
      );

      txMock.order.findUnique.mockResolvedValueOnce(null);
      txMock.restaurant.findUnique.mockResolvedValueOnce({ id: RESTAURANT_ID });
      txMock.order.create.mockRejectedValueOnce(uniqueError);
      mockedPrisma.order.findUnique.mockResolvedValueOnce(sampleOrderSummary);

      const response = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`)
        .set('Idempotency-Key', 'idem-key-race')
        .send(validPayload);

      expect(response.status).toBe(200);
      expect(response.body.order.id).toBe(ORDER_ID);
    });
  });

  describe('GET /api/orders/:id', () => {
    it('prevents a customer from accessing another customer order (403)', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce(sampleOrderDetails);

      const response = await request(app)
        .get(`/api/orders/${ORDER_ID}`)
        .set('Authorization', `Bearer ${tokenFor(OTHER_CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(403);
    });

    it('prevents a restaurant from accessing another restaurant order (403)', async () => {
      mockedPrisma.order.findUnique.mockResolvedValueOnce(sampleOrderDetails);

      const response = await request(app)
        .get(`/api/orders/${ORDER_ID}`)
        .set(
          'Authorization',
          `Bearer ${tokenFor(OTHER_RESTAURANT_OWNER_ID, 'RESTAURANT')}`,
        );

      expect(response.status).toBe(403);
    });
  });

  describe('GET /api/orders', () => {
    it('supports pagination and optional status filtering', async () => {
      mockedPrisma.order.findMany.mockResolvedValueOnce([sampleOrderDetails]);
      mockedPrisma.order.count.mockResolvedValueOnce(1);

      const response = await request(app)
        .get('/api/orders?page=1&limit=10&status=PLACED')
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(200);
      expect(response.body.orders).toHaveLength(1);
      expect(response.body.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 1,
        totalPages: 1,
      });
      expect(mockedPrisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { customerId: CUSTOMER_ID, status: 'PLACED' },
          skip: 0,
          take: 10,
        }),
      );
    });
  });

  describe('PATCH /api/orders/:id/status and POST /api/orders/:id/cancel', () => {
    it('allows restaurant owner to transition PLACED -> ACCEPTED', async () => {
      txMock.order.findUnique
        .mockResolvedValueOnce({
          id: ORDER_ID,
          status: 'PLACED',
          customerId: CUSTOMER_ID,
          restaurant: { ownerId: RESTAURANT_OWNER_ID },
          rider: null,
        })
        .mockResolvedValueOnce({
          ...sampleOrderSummary,
          status: 'ACCEPTED',
        });
      txMock.order.updateMany.mockResolvedValueOnce({ count: 1 });

      const response = await request(app)
        .patch(`/api/orders/${ORDER_ID}/status`)
        .set('Authorization', `Bearer ${tokenFor(RESTAURANT_OWNER_ID, 'RESTAURANT')}`)
        .send({ status: 'ACCEPTED' });

      expect(response.status).toBe(200);
      expect(response.body.order.status).toBe('ACCEPTED');
    });

    it('rejects illegal transition PLACED -> DELIVERED with 409', async () => {
      txMock.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'PLACED',
        customerId: CUSTOMER_ID,
        restaurant: { ownerId: RESTAURANT_OWNER_ID },
        rider: null,
      });

      const response = await request(app)
        .patch(`/api/orders/${ORDER_ID}/status`)
        .set('Authorization', `Bearer ${tokenFor(RESTAURANT_OWNER_ID, 'RESTAURANT')}`)
        .send({ status: 'DELIVERED' });

      expect(response.status).toBe(409);
      expect(txMock.order.updateMany).not.toHaveBeenCalled();
    });

    it('rejects cancelling a READY order with 409', async () => {
      txMock.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'READY',
        customerId: CUSTOMER_ID,
        restaurant: { ownerId: RESTAURANT_OWNER_ID },
        rider: null,
      });

      const response = await request(app)
        .post(`/api/orders/${ORDER_ID}/cancel`)
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(409);
      expect(txMock.order.updateMany).not.toHaveBeenCalled();
    });

    it('returns 409 when a concurrent update already modified the order status', async () => {
      txMock.order.findUnique.mockResolvedValueOnce({
        id: ORDER_ID,
        status: 'PLACED',
        customerId: CUSTOMER_ID,
        restaurant: { ownerId: RESTAURANT_OWNER_ID },
        rider: null,
      });
      txMock.order.updateMany.mockResolvedValueOnce({ count: 0 });

      const response = await request(app)
        .post(`/api/orders/${ORDER_ID}/cancel`)
        .set('Authorization', `Bearer ${tokenFor(CUSTOMER_ID, 'CUSTOMER')}`);

      expect(response.status).toBe(409);
    });
  });
});
