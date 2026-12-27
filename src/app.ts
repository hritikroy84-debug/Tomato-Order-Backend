import express, { type Application } from 'express';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import authRoutes from './routes/auth.routes';
import dispatchRoutes from './routes/dispatch.routes';
import healthRoutes from './routes/health.routes';
import orderRoutes from './routes/order.routes';
import paymentRoutes from './routes/payment.routes';
import riderRoutes from './routes/rider.routes';
import supportRoutes from './routes/support.routes';

const app: Application = express();

// Minimal CORS support for web/mobile clients (configurable via CORS_ORIGIN)
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', env.corsOrigin);
  res.setHeader(
    'Access-Control-Allow-Methods',
    'GET,POST,PATCH,PUT,DELETE,OPTIONS',
  );
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type,Authorization,Idempotency-Key,X-Signature',
  );
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

// Mount payment webhook BEFORE express.json() so HMAC verifies the exact raw request body
app.use(
  '/api/payments/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use('/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/riders', riderRoutes);
app.use('/api/dispatch', dispatchRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/support', supportRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
