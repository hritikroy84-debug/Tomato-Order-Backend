import type { SupportOrderContext } from './supportData.service';

export type DelayReason =
  | 'NONE'
  | 'RESTAURANT_PREPARATION_DELAY'
  | 'RIDER_ASSIGNMENT_DELAY'
  | 'RIDER_MOVEMENT_DELAY'
  | 'UNKNOWN_DELAY';

const PREP_DELAY_THRESHOLD_MS = 15 * 60_000;
const TRANSIT_DELAY_THRESHOLD_MS = 30 * 60_000;

export const classifyDelayReason = (
  context: SupportOrderContext,
  question: string,
  now: Date = new Date(),
): DelayReason => {
  if (context.status === 'DELIVERED' || context.status === 'CANCELLED') {
    return 'NONE';
  }

  const elapsedSinceUpdateMs = now.getTime() - context.updatedAt.getTime();
  const asksAboutDelay = /\b(late|delay|delayed|slow|taking long|wait)\b/i.test(
    question,
  );

  if (
    (context.status === 'PLACED' || context.status === 'ACCEPTED') &&
    elapsedSinceUpdateMs > PREP_DELAY_THRESHOLD_MS
  ) {
    return 'RESTAURANT_PREPARATION_DELAY';
  }

  if (context.status === 'READY' && !context.dispatch.riderAssigned) {
    return 'RIDER_ASSIGNMENT_DELAY';
  }

  if (
    context.status === 'PICKED_UP' &&
    (!context.riderLocation.available ||
      elapsedSinceUpdateMs > TRANSIT_DELAY_THRESHOLD_MS)
  ) {
    return 'RIDER_MOVEMENT_DELAY';
  }

  if (asksAboutDelay) {
    return 'UNKNOWN_DELAY';
  }

  return 'NONE';
};

export interface SupportResponse {
  answer: string;
  mode: 'rule_based_fallback';
  delayReason: DelayReason;
  data: {
    orderId: string;
    status: string;
    paymentStatus: string;
    riderAssigned: boolean;
    riderLocationAvailable: boolean;
    riderLocationStale: boolean;
    etaMinutes: number | null;
    etaDistanceType: string | null;
  } | null;
}

export const generateSupportAnswer = (
  question: string,
  context: SupportOrderContext | null,
  now: Date = new Date(),
): SupportResponse => {
  if (!context) {
    return {
      answer:
        'I could not find any order associated with your account to check right now.',
      mode: 'rule_based_fallback',
      delayReason: 'NONE',
      data: null,
    };
  }

  const delayReason = classifyDelayReason(context, question, now);
  const parts: string[] = [
    `Order ${context.orderId} from ${context.restaurantName} is currently ${context.status}.`,
  ];

  // Payment details from actual DB records only
  if (context.payment) {
    parts.push(
      `Payment status is ${context.payment.status} (amount: ${context.payment.amount}).`,
    );
  } else {
    parts.push('No payment record is currently available for this order.');
  }

  // Rider assignment & live location honesty (never invent missing/stale coordinates)
  if (!context.dispatch.riderAssigned) {
    if (context.status === 'READY') {
      parts.push(
        context.dispatch.offerCount > 0
          ? `A rider has not been assigned yet (${context.dispatch.offerCount} dispatch offer(s) sent; latest offer status: ${context.dispatch.latestOfferStatus}).`
          : 'A rider has not been assigned yet; dispatch is searching for an available nearby rider.',
      );
    } else if (context.status === 'PLACED' || context.status === 'ACCEPTED') {
      parts.push('No rider has been assigned yet because the order is not ready for pickup.');
    }
  } else if (context.riderLocation.available) {
    parts.push(
      `Live rider location is available (last updated ${context.riderLocation.lastLocationUpdate?.toISOString()}).`,
    );
  } else if (context.riderLocation.isStale) {
    parts.push(
      'A rider is assigned, but their live location is currently stale (no update in the last 60 seconds).',
    );
  } else {
    parts.push(
      'A rider is assigned, but their live location is currently unavailable.',
    );
  }

  // ETA details
  if (context.eta) {
    parts.push(
      `Estimated arrival is in approximately ${context.eta.estimatedMinutes} minute(s) (based on a straight-line distance estimate of ${context.eta.distanceKm} km, not live road routing).`,
    );
  } else if (context.status === 'DELIVERED') {
    parts.push('This order has been delivered.');
  } else if (context.status === 'CANCELLED') {
    parts.push('This order has been cancelled.');
  }

  // Delay classification explanation
  switch (delayReason) {
    case 'RESTAURANT_PREPARATION_DELAY':
      parts.push(
        'Likely delay reason: restaurant preparation delay (order has remained in preparation longer than expected).',
      );
      break;
    case 'RIDER_ASSIGNMENT_DELAY':
      parts.push(
        'Likely delay reason: rider assignment delay (order is READY and awaiting rider acceptance).',
      );
      break;
    case 'RIDER_MOVEMENT_DELAY':
      parts.push(
        'Likely delay reason: rider movement delay (order is picked up, but rider tracking is delayed or stale).',
      );
      break;
    case 'UNKNOWN_DELAY':
      parts.push(
        'No specific delay threshold is currently flagged; delay reason is classified as unknown delay.',
      );
      break;
    case 'NONE':
    default:
      break;
  }

  return {
    answer: parts.join(' '),
    mode: 'rule_based_fallback',
    delayReason,
    data: {
      orderId: context.orderId,
      status: context.status,
      paymentStatus: context.payment?.status ?? 'UNAVAILABLE',
      riderAssigned: context.dispatch.riderAssigned,
      riderLocationAvailable: context.riderLocation.available,
      riderLocationStale: context.riderLocation.isStale,
      etaMinutes: context.eta?.estimatedMinutes ?? null,
      etaDistanceType: context.eta?.distanceType ?? null,
    },
  };
};
