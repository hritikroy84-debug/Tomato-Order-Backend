import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { authenticate, requireRole } from '../../src/middleware/auth.middleware';
import { AppError } from '../../src/utils/AppError';

const TEST_SECRET = 'test-only-jwt-secret-key-for-unit-tests';

describe('Auth middleware', () => {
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

  const createMockReq = (authorization?: string): Request =>
    ({
      headers: authorization ? { authorization } : {},
    }) as Request;

  const mockRes = {} as Response;

  describe('authenticate', () => {
    it('rejects requests without Authorization header with 401', () => {
      const next: NextFunction = jest.fn();

      authenticate(createMockReq(), mockRes, next);

      expect(next).toHaveBeenCalledTimes(1);
      const err = (next as jest.Mock).mock.calls[0][0] as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(401);
    });

    it('rejects invalid JWT tokens with 401', () => {
      const next: NextFunction = jest.fn();

      authenticate(createMockReq('Bearer invalid.token.value'), mockRes, next);

      const err = (next as jest.Mock).mock.calls[0][0] as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(401);
      expect(err.message).toMatch(/invalid/i);
    });

    it('rejects expired JWT tokens with 401', () => {
      const expiredToken = jwt.sign(
        { sub: 'user-1', role: 'CUSTOMER' },
        TEST_SECRET,
        { expiresIn: -10 },
      );
      const next: NextFunction = jest.fn();

      authenticate(createMockReq(`Bearer ${expiredToken}`), mockRes, next);

      const err = (next as jest.Mock).mock.calls[0][0] as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(401);
      expect(err.message).toMatch(/expired/i);
    });

    it('attaches authenticated user id and role for valid tokens', () => {
      const token = jwt.sign(
        { sub: 'user-123', role: 'RIDER' },
        TEST_SECRET,
        { expiresIn: '1h' },
      );
      const req = createMockReq(`Bearer ${token}`);
      const next: NextFunction = jest.fn();

      authenticate(req, mockRes, next);

      expect(next).toHaveBeenCalledWith();
      expect(req.user).toEqual({ id: 'user-123', role: 'RIDER' });
    });
  });

  describe('requireRole', () => {
    it('returns 401 if request is unauthenticated', () => {
      const middleware = requireRole('ADMIN');
      const next: NextFunction = jest.fn();

      middleware({} as Request, mockRes, next);

      const err = (next as jest.Mock).mock.calls[0][0] as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(401);
    });

    it('returns 403 if authenticated user lacks required role', () => {
      const middleware = requireRole('RESTAURANT', 'ADMIN');
      const req = { user: { id: 'u1', role: 'CUSTOMER' } } as Request;
      const next: NextFunction = jest.fn();

      middleware(req, mockRes, next);

      const err = (next as jest.Mock).mock.calls[0][0] as AppError;
      expect(err).toBeInstanceOf(AppError);
      expect(err.statusCode).toBe(403);
    });

    it('calls next() when authenticated user has a permitted role', () => {
      const middleware = requireRole('RIDER', 'ADMIN');
      const req = { user: { id: 'u2', role: 'RIDER' } } as Request;
      const next: NextFunction = jest.fn();

      middleware(req, mockRes, next);

      expect(next).toHaveBeenCalledWith();
    });
  });
});
