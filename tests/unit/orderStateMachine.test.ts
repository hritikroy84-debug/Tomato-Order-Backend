import type { OrderStatus } from '@prisma/client';
import {
  assertTransitionPermission,
  assertValidTransition,
  canCancelOrder,
  isTerminalStatus,
  isValidTransition,
} from '../../src/services/orderStateMachine.service';
import { AppError } from '../../src/utils/AppError';

describe('Order state machine', () => {
  it('allows normal linear transitions', () => {
    expect(isValidTransition('PLACED', 'ACCEPTED')).toBe(true);
    expect(isValidTransition('ACCEPTED', 'READY')).toBe(true);
    expect(isValidTransition('READY', 'PICKED_UP')).toBe(true);
    expect(isValidTransition('PICKED_UP', 'DELIVERED')).toBe(true);
  });

  it('allows cancellation only for PLACED and ACCEPTED', () => {
    expect(canCancelOrder('PLACED')).toBe(true);
    expect(canCancelOrder('ACCEPTED')).toBe(true);
    expect(canCancelOrder('READY')).toBe(false);
    expect(canCancelOrder('PICKED_UP')).toBe(false);
    expect(canCancelOrder('DELIVERED')).toBe(false);
    expect(canCancelOrder('CANCELLED')).toBe(false);
  });

  it('treats DELIVERED and CANCELLED as terminal states', () => {
    expect(isTerminalStatus('DELIVERED')).toBe(true);
    expect(isTerminalStatus('CANCELLED')).toBe(true);
    expect(isTerminalStatus('PLACED')).toBe(false);

    const allStatuses: OrderStatus[] = [
      'PLACED',
      'ACCEPTED',
      'READY',
      'PICKED_UP',
      'DELIVERED',
      'CANCELLED',
    ];

    for (const next of allStatuses) {
      expect(() => assertValidTransition('DELIVERED', next)).toThrow(AppError);
      expect(() => assertValidTransition('CANCELLED', next)).toThrow(AppError);
    }
  });

  it('rejects skipping states and backward transitions with 409', () => {
    const illegalPairs: [OrderStatus, OrderStatus][] = [
      ['PLACED', 'READY'],
      ['PLACED', 'PICKED_UP'],
      ['PLACED', 'DELIVERED'],
      ['ACCEPTED', 'PLACED'],
      ['ACCEPTED', 'DELIVERED'],
      ['READY', 'ACCEPTED'],
      ['READY', 'CANCELLED'],
      ['PICKED_UP', 'READY'],
      ['PICKED_UP', 'CANCELLED'],
    ];

    for (const [from, to] of illegalPairs) {
      try {
        assertValidTransition(from, to);
        fail(`Expected ${from} -> ${to} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).statusCode).toBe(409);
      }
    }
  });

  describe('role transition permissions', () => {
    it('allows CUSTOMER to cancel only PLACED and ACCEPTED', () => {
      expect(() =>
        assertTransitionPermission('CUSTOMER', 'PLACED', 'CANCELLED'),
      ).not.toThrow();
      expect(() =>
        assertTransitionPermission('CUSTOMER', 'ACCEPTED', 'CANCELLED'),
      ).not.toThrow();

      expect(() =>
        assertTransitionPermission('CUSTOMER', 'PLACED', 'ACCEPTED'),
      ).toThrow(AppError);
      expect(() =>
        assertTransitionPermission('CUSTOMER', 'READY', 'CANCELLED'),
      ).toThrow(AppError);
    });

    it('allows RESTAURANT only PLACED->ACCEPTED and ACCEPTED->READY', () => {
      expect(() =>
        assertTransitionPermission('RESTAURANT', 'PLACED', 'ACCEPTED'),
      ).not.toThrow();
      expect(() =>
        assertTransitionPermission('RESTAURANT', 'ACCEPTED', 'READY'),
      ).not.toThrow();

      expect(() =>
        assertTransitionPermission('RESTAURANT', 'READY', 'PICKED_UP'),
      ).toThrow(AppError);
      expect(() =>
        assertTransitionPermission('RESTAURANT', 'PLACED', 'CANCELLED'),
      ).toThrow(AppError);
    });

    it('blocks RIDER from arbitrary status changes', () => {
      expect(() =>
        assertTransitionPermission('RIDER', 'READY', 'PICKED_UP'),
      ).toThrow(AppError);
      expect(() =>
        assertTransitionPermission('RIDER', 'PICKED_UP', 'DELIVERED'),
      ).toThrow(AppError);
    });

    it('allows ADMIN valid transitions while assertValidTransition still blocks illegal ones', () => {
      expect(() =>
        assertTransitionPermission('ADMIN', 'READY', 'PICKED_UP'),
      ).not.toThrow();
      expect(() => assertValidTransition('PLACED', 'DELIVERED')).toThrow(AppError);
    });
  });
});
