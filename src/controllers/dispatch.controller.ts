import type { NextFunction, Request, Response } from 'express';
import {
  acceptDispatchOffer,
  getDispatchStatus,
  rejectDispatchOffer,
} from '../services/dispatch.service';
import { AppError } from '../utils/AppError';
import { dispatchOrderIdParamSchema } from '../validators/dispatch.validator';

export const acceptOfferHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { orderId } = dispatchOrderIdParamSchema.parse(req.params);
    const result = await acceptDispatchOffer(orderId, req.user.id);

    res.status(200).json({
      status: 'ok',
      assignment: result,
    });
  } catch (err) {
    next(err);
  }
};

export const rejectOfferHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { orderId } = dispatchOrderIdParamSchema.parse(req.params);
    const result = await rejectDispatchOffer(orderId, req.user.id);

    res.status(200).json({
      status: 'ok',
      offer: result,
    });
  } catch (err) {
    next(err);
  }
};

export const getDispatchStatusHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { orderId } = dispatchOrderIdParamSchema.parse(req.params);
    const dispatch = await getDispatchStatus(orderId, req.user);

    res.status(200).json({
      status: 'ok',
      dispatch,
    });
  } catch (err) {
    next(err);
  }
};
