import type { NextFunction, Request, Response } from 'express';
import { createRateLimiter } from '../../src/middleware/rateLimit.middleware';

const createMockRes = () => {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown;

  const res = {
    setHeader: (key: string, value: string) => {
      headers[key] = value;
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (payload: unknown) => {
      body = payload;
      return res;
    },
  } as unknown as Response;

  return { res, headers, getStatus: () => statusCode, getBody: () => body };
};

describe('Rate limiting middleware', () => {
  it('blocks requests exceeding limit with 429 and standard error format', () => {
    const limiter = createRateLimiter({
      keyPrefix: 'test-limit',
      windowMs: 60_000,
      maxRequests: 2,
      message: 'Rate limit hit',
    });

    const req = { ip: '127.0.0.1' } as Request;
    const next = jest.fn() as NextFunction;

    const r1 = createMockRes();
    limiter(req, r1.res, next);
    const r2 = createMockRes();
    limiter(req, r2.res, next);
    const r3 = createMockRes();
    limiter(req, r3.res, next);

    expect(next).toHaveBeenCalledTimes(2);
    expect(r3.getStatus()).toBe(429);
    expect(r3.headers['Retry-After']).toBeDefined();
    expect(r3.getBody()).toEqual({
      status: 'error',
      message: 'Rate limit hit',
    });
  });

  it('allows normal rider location updates every 5 seconds (12/min under 30/min cap)', () => {
    const riderLimiter = createRateLimiter({
      keyPrefix: 'test-rider-5s',
      windowMs: 60_000,
      maxRequests: 30,
    });

    const req = {
      ip: '127.0.0.1',
      user: { id: 'rider-1', role: 'RIDER' },
    } as Request;
    const next = jest.fn() as NextFunction;

    for (let i = 0; i < 12; i += 1) {
      const mock = createMockRes();
      riderLimiter(req, mock.res, next);
      expect(mock.getStatus()).toBe(200);
    }

    expect(next).toHaveBeenCalledTimes(12);
  });
});
