import dotenv from 'dotenv';

dotenv.config();

const parsePort = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid PORT environment variable: "${value}"`);
  }
  return parsed;
};

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
};

const parsePositiveFloat = (value: string | undefined, fallback: number): number => {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseFloat(value);
  if (Number.isNaN(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
};

const parseBoolean = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === '') {
    return fallback;
  }
  return value.toLowerCase() === 'true' || value === '1';
};

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parsePort(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL ?? '',
  redisUrl: process.env.REDIS_URL ?? '',
  jwtSecret: process.env.JWT_SECRET ?? '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '1d',
  dispatchRadiusKm: parsePositiveInt(process.env.DISPATCH_RADIUS_KM, 5),
  dispatchOfferTimeoutMs: parsePositiveInt(process.env.DISPATCH_OFFER_TIMEOUT_MS, 30_000),
  dispatchMaxNoRiderRetries: parsePositiveInt(process.env.DISPATCH_MAX_NO_RIDER_RETRIES, 3),
  etaAvgSpeedKmh: parsePositiveInt(process.env.ETA_AVG_SPEED_KMH, 25),
  etaPrepBufferMinutes: parsePositiveInt(process.env.ETA_PREP_BUFFER_MINUTES, 10),
  paymentWebhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? '',
  paymentWebhookToleranceSeconds: parsePositiveInt(
    process.env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    300,
  ),
  batchDeliveryEnabled: parseBoolean(process.env.BATCH_DELIVERY_ENABLED, true),
  batchMaxOrdersPerRider: parsePositiveInt(process.env.BATCH_MAX_ORDERS_PER_RIDER, 2),
  batchMaxDetourKm: parsePositiveFloat(process.env.BATCH_MAX_DETOUR_KM, 2.5),
  surgeEnabled: parseBoolean(process.env.SURGE_ENABLED, true),
  surgeMaxMultiplier: parsePositiveFloat(process.env.SURGE_MAX_MULTIPLIER, 2.0),
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
} as const;
