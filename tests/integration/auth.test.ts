import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import app from '../../src/app';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
  },
}));

const mockedUser = prisma.user as unknown as {
  findUnique: jest.Mock;
  create: jest.Mock;
};

const TEST_SECRET = 'test-only-jwt-secret-key-for-integration-tests';

const sampleTimestamp = new Date('2026-01-01T00:00:00.000Z');

describe('Auth API', () => {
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

  describe('POST /api/auth/register', () => {
    it('registers a user, hashes the password, and omits passwordHash', async () => {
      mockedUser.findUnique.mockResolvedValueOnce(null);
      mockedUser.create.mockImplementationOnce(async ({ data }) => ({
        id: '11111111-1111-4111-8111-111111111111',
        name: data.name,
        email: data.email,
        role: data.role,
        createdAt: sampleTimestamp,
        updatedAt: sampleTimestamp,
      }));

      const plainPassword = 'StrongPassword123!';
      const response = await request(app).post('/api/auth/register').send({
        name: 'Asha Sharma',
        email: 'Asha@Example.com',
        password: plainPassword,
        role: 'CUSTOMER',
      });

      expect(response.status).toBe(201);
      expect(response.body.status).toBe('ok');
      expect(response.body.user).toEqual({
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Asha Sharma',
        email: 'asha@example.com',
        role: 'CUSTOMER',
        createdAt: sampleTimestamp.toISOString(),
        updatedAt: sampleTimestamp.toISOString(),
      });
      expect(response.body.user.passwordHash).toBeUndefined();

      const createArgs = mockedUser.create.mock.calls[0][0];
      expect(createArgs.data.passwordHash).not.toBe(plainPassword);
      expect(await bcrypt.compare(plainPassword, createArgs.data.passwordHash)).toBe(
        true,
      );
    });

    it('rejects duplicate email registration with 409', async () => {
      mockedUser.findUnique.mockResolvedValueOnce({ id: 'existing-id' });

      const response = await request(app).post('/api/auth/register').send({
        name: 'Duplicate User',
        email: 'dup@example.com',
        password: 'StrongPassword123!',
        role: 'RIDER',
      });

      expect(response.status).toBe(409);
      expect(response.body.status).toBe('error');
      expect(mockedUser.create).not.toHaveBeenCalled();
    });

    it('prevents public ADMIN registration with 400', async () => {
      const response = await request(app).post('/api/auth/register').send({
        name: 'Admin Attempt',
        email: 'admin@example.com',
        password: 'StrongPassword123!',
        role: 'ADMIN',
      });

      expect(response.status).toBe(400);
      expect(response.body.status).toBe('error');
      expect(mockedUser.create).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/auth/login', () => {
    it('logs in with valid credentials and returns signed JWT without passwordHash', async () => {
      const passwordHash = await bcrypt.hash('ValidPass123!', 10);
      mockedUser.findUnique.mockResolvedValueOnce({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Rohan Verma',
        email: 'rohan@example.com',
        role: 'RESTAURANT',
        passwordHash,
        createdAt: sampleTimestamp,
        updatedAt: sampleTimestamp,
      });

      const response = await request(app).post('/api/auth/login').send({
        email: 'rohan@example.com',
        password: 'ValidPass123!',
      });

      expect(response.status).toBe(200);
      expect(response.body.status).toBe('ok');
      expect(typeof response.body.token).toBe('string');
      expect(response.body.user.passwordHash).toBeUndefined();
      expect(response.body.user.role).toBe('RESTAURANT');

      const decoded = jwt.verify(response.body.token, TEST_SECRET) as jwt.JwtPayload;
      expect(decoded.sub).toBe('22222222-2222-4222-8222-222222222222');
      expect(decoded.role).toBe('RESTAURANT');
    });

    it('rejects incorrect password with 401', async () => {
      const passwordHash = await bcrypt.hash('CorrectPass123!', 10);
      mockedUser.findUnique.mockResolvedValueOnce({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Rohan Verma',
        email: 'rohan@example.com',
        role: 'CUSTOMER',
        passwordHash,
        createdAt: sampleTimestamp,
        updatedAt: sampleTimestamp,
      });

      const response = await request(app).post('/api/auth/login').send({
        email: 'rohan@example.com',
        password: 'WrongPassword!',
      });

      expect(response.status).toBe(401);
      expect(response.body.status).toBe('error');
      expect(response.body.token).toBeUndefined();
    });
  });

  describe('GET /api/auth/me', () => {
    it('returns 401 when JWT is missing', async () => {
      const response = await request(app).get('/api/auth/me');
      expect(response.status).toBe(401);
    });

    it('returns 401 when JWT is invalid', async () => {
      const response = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not.a.valid.jwt');
      expect(response.status).toBe(401);
    });

    it('returns 401 when JWT is expired', async () => {
      const expiredToken = jwt.sign(
        { sub: '33333333-3333-4333-8333-333333333333', role: 'CUSTOMER' },
        TEST_SECRET,
        { expiresIn: -5 },
      );

      const response = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(response.status).toBe(401);
    });

    it('returns authenticated user profile without passwordHash', async () => {
      const token = jwt.sign(
        { sub: '33333333-3333-4333-8333-333333333333', role: 'RIDER' },
        TEST_SECRET,
        { expiresIn: '1h' },
      );

      mockedUser.findUnique.mockResolvedValueOnce({
        id: '33333333-3333-4333-8333-333333333333',
        name: 'Vikram Singh',
        email: 'vikram@example.com',
        role: 'RIDER',
        createdAt: sampleTimestamp,
        updatedAt: sampleTimestamp,
      });

      const response = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        status: 'ok',
        user: {
          id: '33333333-3333-4333-8333-333333333333',
          name: 'Vikram Singh',
          email: 'vikram@example.com',
          role: 'RIDER',
          createdAt: sampleTimestamp.toISOString(),
          updatedAt: sampleTimestamp.toISOString(),
        },
      });
      expect(response.body.user.passwordHash).toBeUndefined();
    });
  });
});
