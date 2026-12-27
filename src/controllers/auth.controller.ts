import type { NextFunction, Request, Response } from 'express';
import { getUserProfile, loginUser, registerUser } from '../services/auth.service';
import { AppError } from '../utils/AppError';
import { loginSchema, registerSchema } from '../validators/auth.validator';

export const register = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const parsed = registerSchema.parse(req.body);
    const user = await registerUser(parsed);

    res.status(201).json({
      status: 'ok',
      user,
    });
  } catch (err) {
    next(err);
  }
};

export const login = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const parsed = loginSchema.parse(req.body);
    const result = await loginUser(parsed);

    res.status(200).json({
      status: 'ok',
      token: result.token,
      user: result.user,
    });
  } catch (err) {
    next(err);
  }
};

export const me = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const user = await getUserProfile(req.user.id);

    res.status(200).json({
      status: 'ok',
      user,
    });
  } catch (err) {
    next(err);
  }
};
