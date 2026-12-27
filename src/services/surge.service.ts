import { env } from '../config/env';

export interface SurgeCalculationResult {
  multiplier: number;
  demandToSupplyRatio: number;
  surgeActive: boolean;
}

/**
 * Calculates a surge factor based on active READY/pending demand vs. available riders.
 * Used strictly as a priority weight among already-eligible riders — never overrides
 * online, staleness (<60s), or capacity constraints.
 */
export const calculateSurgeFactor = (
  activeDemandOrders: number,
  availableRiders: number,
  options?: {
    enabled?: boolean;
    maxMultiplier?: number;
  },
): SurgeCalculationResult => {
  const enabled = options?.enabled ?? env.surgeEnabled;
  const maxMultiplier = Math.max(1, options?.maxMultiplier ?? env.surgeMaxMultiplier);

  if (!enabled || activeDemandOrders <= 0) {
    return {
      multiplier: 1,
      demandToSupplyRatio: 0,
      surgeActive: false,
    };
  }

  const safeSupply = Math.max(availableRiders, 1);
  const ratio = activeDemandOrders / safeSupply;

  if (ratio <= 1) {
    return {
      multiplier: 1,
      demandToSupplyRatio: Number(ratio.toFixed(2)),
      surgeActive: false,
    };
  }

  const rawMultiplier = 1 + (ratio - 1) * 0.25;
  const capped = Math.min(maxMultiplier, Number(rawMultiplier.toFixed(2)));

  return {
    multiplier: capped,
    demandToSupplyRatio: Number(ratio.toFixed(2)),
    surgeActive: capped > 1,
  };
};

/**
 * Lower score = higher dispatch priority.
 */
export const computeAssignmentPriorityScore = (
  straightLineDistanceKm: number,
  surgeMultiplier: number,
): number => {
  const safeMultiplier = Math.max(1, surgeMultiplier);
  return Number((straightLineDistanceKm / safeMultiplier).toFixed(4));
};
