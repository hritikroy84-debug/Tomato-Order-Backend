import { Prisma } from '@prisma/client';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';
import { computeWebhookSignature } from '../../src/utils/webhookSignature';

const txMock = {
  payment: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  order: {
    findUnique: jest.fn(),
  },
};

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $transaction: jest.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    payment: {
      findUnique: jest.fn(),
    },
  },
}));

const mockedPrisma = prisma as unknown as {
  payment: { findUnique: jest.Mock };
};

const TEST_WEBHOOK_SECRET = 'test-only-webhook-secret-key';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';

const buildSignedRequest = (
  payload: Record<string, unknown>,
  timestamp: number = Math.floor(Date.now() / 1000),
  secret: string = TEST_WEBHOOK_SECRET,
) => {
  const rawBody = JSON.stringify(payload);
  const sig = computeWebhookSignature(
    timestamp,
    Buffer.from(rawBody, 'utf8'),
    secret,
  );
  return { rawBody, header: `t=${timestamp},v1=${sig}` };
};

describe('POST /api/payments/webhook', () => {
  const originalSecret = process.env.PAYMENT_WEBHOOK_SECRET;

  beforeAll(() => {
    process.env.PAYMENT_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
  });

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.PAYMENT_WEBHOOK_SECRET;
    } else {
      process.env.PAYMENT_WEBHOOK_SECRET = originalSecret;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const validPayload = {
    id: 'evt_123',
    type: 'payment.succeeded',
    data: {
      order_id: ORDER_ID,
      amount: 500,
    },
  };

  it('accepts a valid HMAC-SHA256 signature and records payment', async () => {
    const now = new Date();
    txMock.payment.findUnique.mockResolvedValueOnce(null);
    txMock.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      total: new Prisma.Decimal('500.00'),
      status: 'PLACED',
    });
    txMock.payment.create.mockResolvedValueOnce({
      id: PAYMENT_ID,
      orderId: ORDER_ID,
      amount: new Prisma.Decimal('500.00'),
      status: 'CAPTURED',
      providerEventId: 'evt_123',
      createdAt: now,
      updatedAt: now,
    });

    const { rawBody, header } = buildSignedRequest(validPayload);

    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody);

    expect(response.status).toBe(200);
    expect(response.body.duplicate).toBe(false);
    expect(response.body.payment.status).toBe('CAPTURED');
    expect(response.body.payment.providerEventId).toBe('evt_123');
  });

  it('rejects a forged signature with 401 and never creates payment', async () => {
    const { rawBody, header } = buildSignedRequest(
      validPayload,
      Math.floor(Date.now() / 1000),
      'wrong-secret',
    );

    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody);

    expect(response.status).toBe(401);
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });

  it('rejects a stale timestamp with 401 and never creates payment', async () => {
    const staleTimestamp = Math.floor(Date.now() / 1000) - 600; // 10 min ago
    const { rawBody, header } = buildSignedRequest(validPayload, staleTimestamp);

    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody);

    expect(response.status).toBe(401);
    expect(response.body.message).toMatch(/stale/i);
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });

  it('handles replayed/duplicate event idempotently without duplicate records', async () => {
    const existing = {
      id: PAYMENT_ID,
      orderId: ORDER_ID,
      amount: new Prisma.Decimal('500.00'),
      status: 'CAPTURED',
      providerEventId: 'evt_123',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    txMock.payment.findUnique.mockResolvedValueOnce(existing);

    const { rawBody, header } = buildSignedRequest(validPayload);

    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody);

    expect(response.status).toBe(200);
    expect(response.body.duplicate).toBe(true);
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });

  it('recovers idempotently on concurrent duplicate P2002 replay', async () => {
    const existing = {
      id: PAYMENT_ID,
      orderId: ORDER_ID,
      amount: new Prisma.Decimal('500.00'),
      status: 'CAPTURED',
      providerEventId: 'evt_123',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    txMock.payment.findUnique.mockResolvedValueOnce(null);
    txMock.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      total: new Prisma.Decimal('500.00'),
      status: 'PLACED',
    });
    txMock.payment.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    mockedPrisma.payment.findUnique.mockResolvedValueOnce(existing);

    const { rawBody, header } = buildSignedRequest(validPayload);

    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody);

    expect(response.status).toBe(200);
    expect(response.body.duplicate).toBe(true);
  });

  it('rejects wrong payment amount with 400 and never creates payment', async () => {
    txMock.payment.findUnique.mockResolvedValueOnce(null);
    txMock.order.findUnique.mockResolvedValueOnce({
      id: ORDER_ID,
      total: new Prisma.Decimal('750.00'),
      status: 'PLACED',
    });

    const { rawBody, header } = buildSignedRequest(validPayload);

    const response = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(rawBody);

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/amount/i);
    expect(txMock.payment.create).not.toHaveBeenCalled();
  });
});
