import { Prisma } from '@prisma/client';
import crypto from 'node:crypto';
import { checkDatabaseConnection, prisma } from '../config/prisma';
import { disconnectRedis } from '../config/redis';
import {
  acceptDispatchOffer,
  handleOfferTimeout,
  processDispatchOrder,
  rejectDispatchOffer,
} from '../services/dispatch.service';
import { updateRiderLocation } from '../services/riderLocation.service';

const SIM_RIDERS = Number.parseInt(process.env.SIM_RIDERS ?? '100', 10);
const SIM_ORDERS = Number.parseInt(process.env.SIM_ORDERS ?? '300', 10);
const SIM_DURATION_SECONDS = Number.parseInt(
  process.env.SIM_DURATION_SECONDS ?? '120',
  10,
);
const SIM_ACCEPT_RATE = Number.parseFloat(process.env.SIM_ACCEPT_RATE ?? '0.75');
const SIM_REJECT_RATE = Number.parseFloat(process.env.SIM_REJECT_RATE ?? '0.15');
const BASE_LAT = 12.9716;
const BASE_LNG = 77.5946;

const randomOffset = (maxDeg = 0.03): number => (Math.random() * 2 - 1) * maxDeg;

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[Math.max(0, idx)];
};

const runSimulator = async (): Promise<void> => {
  const dbCheck = await checkDatabaseConnection();
  if (!dbCheck.connected) {
    console.error(
      `Cannot run dispatch simulator: PostgreSQL is not connected (${dbCheck.error ?? 'unknown error'}).`,
    );
    process.exitCode = 1;
    return;
  }

  const runId = crypto.randomBytes(4).toString('hex');
  const startWall = Date.now();
  const dispatchDurationsMs: number[] = [];
  const queueDurationsMs: number[] = [];
  let assignmentFailures = 0;

  console.log(
    `Starting Tomato Live dispatch simulation (${runId}): ${SIM_RIDERS} riders, ${SIM_ORDERS} orders over ${SIM_DURATION_SECONDS}s`,
  );

  // Create customer & restaurant using real database rows
  const customer = await prisma.user.create({
    data: {
      name: `Sim Customer ${runId}`,
      email: `sim-customer-${runId}@example.local`,
      passwordHash: 'simulator-placeholder-hash',
      role: 'CUSTOMER',
    },
    select: { id: true },
  });

  const restaurant = await prisma.restaurant.create({
    data: {
      name: `Sim Restaurant ${runId}`,
      address: 'MG Road, Bengaluru',
      latitude: BASE_LAT,
      longitude: BASE_LNG,
    },
    select: { id: true },
  });

  // Create riders and seed live PostGIS/Redis GEO locations
  const riders: { riderId: string; userId: string }[] = [];
  for (let i = 0; i < SIM_RIDERS; i += 1) {
    const user = await prisma.user.create({
      data: {
        name: `Sim Rider ${runId}-${i}`,
        email: `sim-rider-${runId}-${i}@example.local`,
        passwordHash: 'simulator-placeholder-hash',
        role: 'RIDER',
      },
      select: { id: true },
    });

    const rider = await prisma.rider.create({
      data: {
        userId: user.id,
        isOnline: true,
        isAvailable: true,
        capacity: 2,
        currentLoad: 0,
      },
      select: { id: true },
    });

    await updateRiderLocation(user.id, {
      latitude: BASE_LAT + randomOffset(0.025),
      longitude: BASE_LNG + randomOffset(0.025),
    });

    riders.push({ riderId: rider.id, userId: user.id });
  }

  const riderUserById = new Map(riders.map((r) => [r.riderId, r.userId]));

  // Create orders and transition to READY across the configured simulation window
  const orderIds: string[] = [];
  const spacingMs = Math.max(
    1,
    Math.floor((SIM_DURATION_SECONDS * 1000) / SIM_ORDERS),
  );

  for (let i = 0; i < SIM_ORDERS; i += 1) {
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        status: 'READY',
        total: new Prisma.Decimal('299.00'),
        deliveryAddress: `Sim Address ${i}`,
        deliveryLatitude: BASE_LAT + randomOffset(0.02),
        deliveryLongitude: BASE_LNG + randomOffset(0.02),
        idempotencyKey: `sim-${runId}-order-${i}`,
      },
      select: { id: true },
    });
    orderIds.push(order.id);
  }

  // Dispatch orders using real backend dispatch services concurrently
  const workerTasks = orderIds.map(async (orderId, index) => {
    const scheduledDelay = Math.min(index * spacingMs, SIM_DURATION_SECONDS * 1000);
    if (scheduledDelay > 0 && process.env.SIM_FAST_MODE !== 'true') {
      await new Promise((resolve) => setTimeout(resolve, scheduledDelay));
    }

    const orderDispatchStart = Date.now();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const qStart = Date.now();
      const result = await processDispatchOrder(orderId, attempt);
      queueDurationsMs.push(Date.now() - qStart);

      if (result.outcome !== 'OFFER_CREATED' || !result.riderId || !result.offerId) {
        if (result.outcome === 'ALREADY_ASSIGNED') {
          break;
        }
        continue;
      }

      const riderUserId = riderUserById.get(result.riderId);
      if (!riderUserId) {
        assignmentFailures += 1;
        break;
      }

      const roll = Math.random();
      try {
        if (roll < SIM_ACCEPT_RATE) {
          await acceptDispatchOffer(orderId, riderUserId);
          dispatchDurationsMs.push(Date.now() - orderDispatchStart);
          break;
        }
        if (roll < SIM_ACCEPT_RATE + SIM_REJECT_RATE) {
          await rejectDispatchOffer(orderId, riderUserId);
        } else {
          await prisma.dispatchOffer.update({
            where: { id: result.offerId },
            data: { expiresAt: new Date(Date.now() - 1000) },
          });
          await handleOfferTimeout(orderId, result.offerId);
        }
      } catch {
        assignmentFailures += 1;
      }
    }
  });

  await Promise.allSettled(workerTasks);

  // Automated correctness checks against PostgreSQL
  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds } },
    select: { id: true, riderId: true, status: true },
  });

  const assignedOrders = orders.filter((o) => o.riderId !== null);
  const unassignedOrders = orders.filter((o) => o.riderId === null);

  const duplicateAcceptedRows = await prisma.$queryRaw<{ order_id: string; cnt: bigint }[]>`
    SELECT "order_id", COUNT(*)::bigint AS cnt
    FROM "dispatch_offers"
    WHERE "order_id" = ANY(${orderIds}::uuid[]) AND "status" = 'ACCEPTED'
    GROUP BY "order_id"
    HAVING COUNT(*) > 1
  `;

  const duplicatePendingRows = await prisma.$queryRaw<{ order_id: string; cnt: bigint }[]>`
    SELECT "order_id", COUNT(*)::bigint AS cnt
    FROM "dispatch_offers"
    WHERE "order_id" = ANY(${orderIds}::uuid[]) AND "status" = 'PENDING'
    GROUP BY "order_id"
    HAVING COUNT(*) > 1
  `;

  const capacityViolations = await prisma.rider.count({
    where: {
      id: { in: riders.map((r) => r.riderId) },
      currentLoad: { gt: 2 },
    },
  });

  const staleAssigned = await prisma.order.count({
    where: {
      id: { in: orderIds },
      riderId: { not: null },
      rider: {
        OR: [
          { isOnline: false },
          { lastLocationUpdate: { lt: new Date(Date.now() - 60_000) } },
        ],
      },
    },
  });

  const lateAccepted = await prisma.$queryRaw<{ cnt: bigint }[]>`
    SELECT COUNT(*)::bigint AS cnt
    FROM "dispatch_offers"
    WHERE "order_id" = ANY(${orderIds}::uuid[])
      AND "status" = 'ACCEPTED'
      AND "responded_at" > "expires_at"
  `;

  const avgDispatchMs =
    dispatchDurationsMs.length > 0
      ? Math.round(
          dispatchDurationsMs.reduce((sum, v) => sum + v, 0) /
            dispatchDurationsMs.length,
        )
      : 0;

  const avgQueueMs =
    queueDurationsMs.length > 0
      ? Math.round(
          queueDurationsMs.reduce((sum, v) => sum + v, 0) /
            queueDurationsMs.length,
        )
      : 0;

  console.log('\n=== Tomato Live Dispatch Simulation Summary ===');
  console.log(`Run ID:                    ${runId}`);
  console.log(`Total elapsed:             ${Date.now() - startWall} ms`);
  console.log(`Total orders processed:    ${orders.length}`);
  console.log(`Successfully assigned:     ${assignedOrders.length}`);
  console.log(`Unassigned orders:         ${unassignedOrders.length}`);
  console.log(`Assignment failures:       ${assignmentFailures}`);
  console.log(`Duplicate assignments:     ${duplicateAcceptedRows.length}`);
  console.log(`Duplicate active offers:   ${duplicatePendingRows.length}`);
  console.log(`Rider capacity violations: ${capacityViolations}`);
  console.log(`Assigned to stale/offline: ${staleAssigned}`);
  console.log(`Late expired acceptances:  ${Number(lateAccepted[0]?.cnt ?? 0)}`);
  console.log(`Avg dispatch time:         ${avgDispatchMs} ms`);
  console.log(`P95 dispatch time:         ${Math.round(percentile(dispatchDurationsMs, 95))} ms`);
  console.log(`Avg queue processing time: ${avgQueueMs} ms`);
};

void runSimulator()
  .catch((err: unknown) => {
    console.error('Simulator failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([prisma.$disconnect(), disconnectRedis()]);
  });
