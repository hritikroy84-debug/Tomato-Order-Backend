import {
  calculateHaversineDistanceKm,
  estimateOrderEta,
} from '../../src/services/eta.service';

describe('ETA service', () => {
  it('computes Haversine straight-line distance accurately', () => {
    // Same point -> 0 km
    expect(calculateHaversineDistanceKm(12.9716, 77.5946, 12.9716, 77.5946)).toBeCloseTo(
      0,
      5,
    );

    // Bengaluru MG Road to Indiranagar (~4.9 - 5.2 km straight-line)
    const distance = calculateHaversineDistanceKm(
      12.9716,
      77.5946,
      12.9784,
      77.6408,
    );
    expect(distance).toBeGreaterThan(4.5);
    expect(distance).toBeLessThan(5.5);
  });

  it('returns null for terminal order statuses', () => {
    expect(
      estimateOrderEta({
        orderStatus: 'DELIVERED',
        deliveryLatitude: 12.97,
        deliveryLongitude: 77.59,
        restaurantLatitude: 12.98,
        restaurantLongitude: 77.64,
        riderLatitude: 12.975,
        riderLongitude: 77.61,
      }),
    ).toBeNull();

    expect(
      estimateOrderEta({
        orderStatus: 'CANCELLED',
        deliveryLatitude: 12.97,
        deliveryLongitude: 77.59,
        restaurantLatitude: 12.98,
        restaurantLongitude: 77.64,
        riderLatitude: null,
        riderLongitude: null,
      }),
    ).toBeNull();
  });

  it('returns documented straight_line_estimate ETA and drops prep buffer when PICKED_UP', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const placedEta = estimateOrderEta({
      orderStatus: 'PLACED',
      deliveryLatitude: 12.9716,
      deliveryLongitude: 77.5946,
      restaurantLatitude: 12.9784,
      restaurantLongitude: 77.6408,
      riderLatitude: null,
      riderLongitude: null,
      now,
    });

    const pickedUpEta = estimateOrderEta({
      orderStatus: 'PICKED_UP',
      deliveryLatitude: 12.9716,
      deliveryLongitude: 77.5946,
      restaurantLatitude: 12.9784,
      restaurantLongitude: 77.6408,
      riderLatitude: 12.9784,
      riderLongitude: 77.6408,
      now,
    });

    expect(placedEta).not.toBeNull();
    expect(pickedUpEta).not.toBeNull();
    expect(placedEta?.distanceType).toBe('straight_line_estimate');
    expect(pickedUpEta?.prepBufferMinutes).toBe(0);
    expect(pickedUpEta!.estimatedMinutes).toBeLessThan(placedEta!.estimatedMinutes);
  });
});
