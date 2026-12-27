import { PrismaClient } from '@prisma/client';
import { env } from './env';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    datasources: env.databaseUrl
      ? {
          db: {
            url: env.databaseUrl,
          },
        }
      : undefined,
    log: env.nodeEnv === 'development' ? ['warn', 'error'] : ['error'],
  });

if (env.nodeEnv !== 'production') {
  globalForPrisma.prisma = prisma;
}

export interface ConnectionCheckResult {
  connected: boolean;
  error?: string;
}

export const checkDatabaseConnection = async (): Promise<ConnectionCheckResult> => {
  if (!env.databaseUrl) {
    return { connected: false, error: 'DATABASE_URL is not configured' };
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
    return { connected: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown database error';
    return { connected: false, error: message };
  }
};
