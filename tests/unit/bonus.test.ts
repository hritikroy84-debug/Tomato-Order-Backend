import {
  evaluateBatchEligibility,
  type BatchOrderCandidate,
} from '../../src/services/batchDelivery.service';
import {
  calculateSurgeFactor,
  computeAssignmentPriorityScore,
} from '../../src/services/surge.service';

describe('Bonus features: Batch delivery & Surge-aware assignment', () => {
  const baseOrder: BatchOrderCandidate = {
    id: 'order-1',
    status: 'READY',
    riderId: null,
    restaurantId: 'rest-1',
    restaurantLatitude: 12.9716,
    restaurantLongitude: 77.5946,
    deliveryLatitude: 12.975,
    deliveryLongitude: 77.6,
  };

  describe('evaluateBatchEligibility', () => {
    it('allows batching two READY unassigned orders with nearby pickup and dropoff', () => {
      const candidate: BatchOrderCandidate = {
        ...baseOrder,
        id: 'order-2',
        deliveryLatitude: 12.979,
        deliveryLongitude: 77.604,
      };

      const result = evaluateBatchEligibility(baseOrder, candidate, 2, 1, {
        enabled: true,
        maxOrdersPerRider: 2,
        maxDetourKm: 2.5,
      });

      expect(result.eligible).toBe(true);
      expect(result.pickupDistanceKm).toBe(0);
      expect(result.dropoffDistanceKm).toBeLessThanOrEqual(2.5);
    });

    it('rejects batching when disabled, rider at capacity, incompatible status, or dropoff too far', () => {
      const candidate: BatchOrderCandidate = { ...baseOrder, id: 'order-2' };

      expect(
        evaluateBatchEligibility(baseOrder, candidate, 2, 1, { enabled: false }).eligible,
      ).toBe(false);

      expect(
        evaluateBatchEligibility(baseOrder, candidate, 2, 2, {
          enabled: true,
          maxOrdersPerRider: 2,
        }).eligible,
      ).toBe(false);

      expect(
        evaluateBatchEligibility(
          baseOrder,
          { ...candidate, status: 'PLACED' },
          2,
          1,
          { enabled: true },
        ).eligible,
      ).toBe(false);

      expect(
        evaluateBatchEligibility(
          baseOrder,
          { ...candidate, deliveryLatitude: 13.1, deliveryLongitude: 77.8 },
          2,
          1,
          { enabled: true, maxDetourKm: 2.5 },
        ).eligible,
      ).toBe(false);
    });
  });

  describe('calculateSurgeFactor & priority score', () => {
    it('returns 1.0 multiplier when demand <= supply or surge disabled', () => {
      expect(calculateSurgeFactor(5, 10, { enabled: true }).multiplier).toBe(1);
      expect(calculateSurgeFactor(20, 5, { enabled: false }).multiplier).toBe(1);
    });

    it('increases multiplier proportionally to demand/supply ratio and caps at maxMultiplier', () => {
      const moderate = calculateSurgeFactor(10, 5, {
        enabled: true,
        maxMultiplier: 2,
      });
      expect(moderate.surgeActive).toBe(true);
      expect(moderate.multiplier).toBe(1.25);

      const capped = calculateSurgeFactor(100, 1, {
        enabled: true,
        maxMultiplier: 2,
      });
      expect(capped.multiplier).toBe(2);
    });

    it('prioritizes shorter effective score under higher surge without altering eligibility', () => {
      const normalScore = computeAssignmentPriorityScore(2.0, 1.0);
      const surgeScore = computeAssignmentPriorityScore(2.0, 1.5);
      expect(surgeScore).toBeLessThan(normalScore);
    });
  });
});
