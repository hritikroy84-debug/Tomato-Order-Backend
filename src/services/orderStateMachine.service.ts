import type { OrderStatus, UserRole } from '@prisma/client';
import { AppError } from '../utils/AppError';

const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
]);

const TERMINAL_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'DELIVERED',
  'CANCELLED',
]);

export const canCancelOrder = (status: OrderStatus): boolean => {
  return CANCELLABLE_STATUSES.has(status);
};

export const isTerminalStatus = (status: OrderStatus): boolean => {
  return TERMINAL_STATUSES.has(status);
};

export const isValidTransition = (
  from: OrderStatus,
  to: OrderStatus,
): boolean => {
  return ALLOWED_TRANSITIONS[from].includes(to);
};

export const assertValidTransition = (
  from: OrderStatus,
  to: OrderStatus,
): void => {
  if (from === to) {
    throw new AppError(`Order is already in status ${from}`, 409);
  }

  if (isTerminalStatus(from)) {
    throw new AppError(
      `Cannot transition order from terminal status ${from} to ${to}`,
      409,
    );
  }

  if (to === 'CANCELLED' && !canCancelOrder(from)) {
    throw new AppError(
      `Order cannot be cancelled when in status ${from}`,
      409,
    );
  }

  if (!isValidTransition(from, to)) {
    throw new AppError(
      `Illegal order status transition: ${from} -> ${to}`,
      409,
    );
  }
};

export const assertTransitionPermission = (
  role: UserRole,
  from: OrderStatus,
  to: OrderStatus,
): void => {
  if (role === 'ADMIN') {
    // Admins still must obey state-machine legality checked by assertValidTransition.
    return;
  }

  if (role === 'CUSTOMER') {
    if (to === 'CANCELLED' && canCancelOrder(from)) {
      return;
    }
    throw new AppError(
      'Customers may only cancel orders while PLACED or ACCEPTED',
      403,
    );
  }

  if (role === 'RESTAURANT') {
    if (
      (from === 'PLACED' && to === 'ACCEPTED') ||
      (from === 'ACCEPTED' && to === 'READY')
    ) {
      return;
    }
    throw new AppError(
      'Restaurants may only transition orders from PLACED -> ACCEPTED or ACCEPTED -> READY',
      403,
    );
  }

  // RIDER cannot arbitrarily mutate order status via this endpoint.
  throw new AppError(
    'Riders are not permitted to change order status through this endpoint',
    403,
  );
};
