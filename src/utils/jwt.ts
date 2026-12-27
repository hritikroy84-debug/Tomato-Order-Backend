import type { UserRole } from '@prisma/client';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env';
import type { AuthTokenPayload } from '../types/auth';
import { AppError } from './AppError';

const VALID_ROLES = new Set<UserRole>(['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN']);

const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET ?? env.jwtSecret;
  if (!secret) {
    throw new AppError('JWT_SECRET is not configured on the server', 500, false);
  }
  return secret;
};

export const signAccessToken = (userId: string, role: UserRole): string => {
  const secret = getJwtSecret();
  const expiresIn = (process.env.JWT_EXPIRES_IN ?? env.jwtExpiresIn) as SignOptions['expiresIn'];

  return jwt.sign({ sub: userId, role }, secret, {
    expiresIn,
  });
};

export const verifyAccessToken = (token: string): AuthTokenPayload => {
  const secret = getJwtSecret();

  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, secret);
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new AppError('Authentication token has expired', 401);
    }
    throw new AppError('Invalid authentication token', 401);
  }

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.sub !== 'string' ||
    typeof decoded.role !== 'string' ||
    !VALID_ROLES.has(decoded.role as UserRole)
  ) {
    throw new AppError('Invalid authentication token payload', 401);
  }

  return {
    sub: decoded.sub,
    role: decoded.role as UserRole,
    iat: decoded.iat,
    exp: decoded.exp,
  };
};
