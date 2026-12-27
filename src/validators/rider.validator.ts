import { z } from 'zod';

export const DEFAULT_SEARCH_RADIUS_KM = 5;
export const MAX_SEARCH_RADIUS_KM = 25;

export const updateRiderLocationSchema = z
  .object({
    latitude: z
      .number()
      .finite()
      .min(-90, 'latitude must be >= -90')
      .max(90, 'latitude must be <= 90'),
    longitude: z
      .number()
      .finite()
      .min(-180, 'longitude must be >= -180')
      .max(180, 'longitude must be <= 180'),
  })
  .strict();

export const riderIdParamSchema = z.object({
  riderId: z.string().uuid('riderId must be a valid UUID'),
});

export const nearbyRidersQuerySchema = z.object({
  latitude: z.coerce
    .number()
    .finite()
    .min(-90, 'latitude must be >= -90')
    .max(90, 'latitude must be <= 90'),
  longitude: z.coerce
    .number()
    .finite()
    .min(-180, 'longitude must be >= -180')
    .max(180, 'longitude must be <= 180'),
  radius: z.coerce
    .number()
    .finite()
    .positive('radius must be greater than 0')
    .max(
      MAX_SEARCH_RADIUS_KM,
      `radius must not exceed ${MAX_SEARCH_RADIUS_KM} km`,
    )
    .default(DEFAULT_SEARCH_RADIUS_KM),
});

export type UpdateRiderLocationInput = z.infer<typeof updateRiderLocationSchema>;
export type NearbyRidersQuery = z.infer<typeof nearbyRidersQuerySchema>;
