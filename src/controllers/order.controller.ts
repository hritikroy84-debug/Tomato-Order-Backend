import type { NextFunction, Request, Response } from 'express';
import {
  cancelOrder,
  createOrder,
  getOrderById,
  listOrders,
  transitionOrderStatus,
} from '../services/order.service';
import { getOrderTrackingSnapshot } from '../services/tracking.service';
import { AppError } from '../utils/AppError';
import {
  createOrderSchema,
  idempotencyKeySchema,
  listOrdersQuerySchema,
  orderIdParamSchema,
  updateOrderStatusSchema,
} from '../validators/order.validator';

export const createOrderHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const idempotencyKey = idempotencyKeySchema.parse(
      req.header('Idempotency-Key'),
    );
    const input = createOrderSchema.parse(req.body);

    const { order, created } = await createOrder(
      req.user.id,
      idempotencyKey,
      input,
    );

    res.status(created ? 201 : 200).json({
      status: 'ok',
      order,
    });
  } catch (err) {
    next(err);
  }
};

export const getOrderHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const order = await getOrderById(id, req.user);

    res.status(200).json({
      status: 'ok',
      order,
    });
  } catch (err) {
    next(err);
  }
};

export const listOrdersHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const query = listOrdersQuerySchema.parse(req.query);
    const result = await listOrders(req.user, query);

    res.status(200).json({
      status: 'ok',
      ...result,
    });
  } catch (err) {
    next(err);
  }
};

export const updateOrderStatusHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const { status } = updateOrderStatusSchema.parse(req.body);
    const order = await transitionOrderStatus(id, status, req.user);

    res.status(200).json({
      status: 'ok',
      order,
    });
  } catch (err) {
    next(err);
  }
};

export const cancelOrderHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const order = await cancelOrder(id, req.user);

    res.status(200).json({
      status: 'ok',
      order,
    });
  } catch (err) {
    next(err);
  }
};

export const getOrderTrackingHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const { id } = orderIdParamSchema.parse(req.params);
    const tracking = await getOrderTrackingSnapshot(id, req.user);

    res.status(200).json({
      status: 'ok',
      tracking,
    });
  } catch (err) {
    next(err);
  }
};
