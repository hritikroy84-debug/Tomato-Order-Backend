import type { NextFunction, Request, Response } from 'express';
import {
  findNearbyRiders,
  getRiderLocation,
  updateRiderLocation,
} from '../services/riderLocation.service';
import { AppError } from '../utils/AppError';
import {
  nearbyRidersQuerySchema,
  riderIdParamSchema,
  updateRiderLocationSchema,
} from '../validators/rider.validator';

export const updateLocationHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const input = updateRiderLocationSchema.parse(req.body);
    const location = await updateRiderLocation(req.user.id, input);

    res.status(200).json({
      status: 'ok',
      location,
    });
  } catch (err) {
    next(err);
  }
};

export const getRiderLocationHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { riderId } = riderIdParamSchema.parse(req.params);
    const location = await getRiderLocation(riderId, req.user);

    res.status(200).json({
      status: 'ok',
      location,
    });
  } catch (err) {
    next(err);
  }
};

export const getNearbyRidersHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const query = nearbyRidersQuerySchema.parse(req.query);
    const result = await findNearbyRiders(
      query.latitude,
      query.longitude,
      query.radius,
    );

    res.status(200).json({
      status: 'ok',
      ...result,
    });
  } catch (err) {
    next(err);
  }
};
