import type { NextFunction, Request, Response } from 'express';
import { generateSupportAnswer } from '../services/supportAi.service';
import { getCustomerOrderSupportContext } from '../services/supportData.service';
import { AppError } from '../utils/AppError';
import { supportAskSchema } from '../validators/support.validator';

export const askSupportHandler = async (
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) {
      throw new AppError('Authentication required', 401);
    }

    const input = supportAskSchema.parse(req.body);
    const context = await getCustomerOrderSupportContext(
      req.user.id,
      input.orderId,
    );
    const supportResponse = generateSupportAnswer(input.question, context);

    res.status(200).json({
      status: 'ok',
      ...supportResponse,
    });
  } catch (err) {
    next(err);
  }
};
