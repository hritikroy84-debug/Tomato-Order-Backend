import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { AppError } from '../utils/AppError';

interface FieldIssue {
  field: string;
  message: string;
}

interface ErrorResponse {
  status: 'error';
  message: string;
  errors?: FieldIssue[];
  stack?: string;
}

export const notFoundHandler = (
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
};

export const errorHandler = (
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  if (err instanceof ZodError) {
    const errors: FieldIssue[] = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));

    res.status(400).json({
      status: 'error',
      message: 'Validation failed',
      errors,
    } satisfies ErrorResponse);
    return;
  }

  const isAppError = err instanceof AppError;
  const statusCode = isAppError ? err.statusCode : 500;
  const message =
    isAppError && err.isOperational ? err.message : 'Internal server error';

  const body: ErrorResponse = {
    status: 'error',
    message,
  };

  if (env.nodeEnv === 'development') {
    body.stack = err.stack;
  }

  res.status(statusCode).json(body);
};
