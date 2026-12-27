import type { NextFunction, Request, Response } from 'express';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message?: string;
}

export const createRateLimiter = (options: RateLimitOptions) => {
  const buckets = new Map<string, RateLimitBucket>();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }, options.windowMs);
  cleanup.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const identifier = req.user?.id ?? req.ip ?? 'anonymous';
    const key = `${options.keyPrefix}:${identifier}`;
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = {
        count: 0,
        resetAt: now + options.windowMs,
      };
      buckets.set(key, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, options.maxRequests - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > options.maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((bucket.resetAt - now) / 1000),
      );
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        status: 'error',
        message:
          options.message ?? 'Too many requests. Please slow down and try again.',
      });
      return;
    }

    next();
  };
};

// Pre-configured limiters following project operational guidelines
export const authRateLimiter = createRateLimiter({
  keyPrefix: 'auth',
  windowMs: 15 * 60_000,
  maxRequests: 30,
  message: 'Too many authentication attempts. Please try again later.',
});

export const orderCreateRateLimiter = createRateLimiter({
  keyPrefix: 'order-create',
  windowMs: 60_000,
  maxRequests: 30,
  message: 'Too many order creation requests. Please try again shortly.',
});

// Allows normal rider updates every 5 seconds (12/min) with generous headroom (30/min)
export const riderLocationRateLimiter = createRateLimiter({
  keyPrefix: 'rider-location',
  windowMs: 60_000,
  maxRequests: 30,
  message: 'Location update rate limit exceeded. Updates are expected every 5 seconds.',
});

export const supportRateLimiter = createRateLimiter({
  keyPrefix: 'support',
  windowMs: 60_000,
  maxRequests: 20,
  message: 'Too many support questions. Please wait a moment and try again.',
});
