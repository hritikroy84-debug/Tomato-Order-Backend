import crypto from 'node:crypto';
import { env } from '../config/env';
import { AppError } from './AppError';

interface ParsedSignatureHeader {
  timestamp: number;
  signatureHex: string;
}

export const parseSignatureHeader = (
  header: string | undefined,
): ParsedSignatureHeader => {
  if (!header) {
    throw new AppError('Missing X-Signature header', 401);
  }

  const parts = header.split(',').map((part) => part.trim());
  let timestampStr: string | undefined;
  let signatureHex: string | undefined;

  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();

    if (key === 't') {
      timestampStr = value;
    } else if (key === 'v1') {
      signatureHex = value;
    }
  }

  if (!timestampStr || !signatureHex) {
    throw new AppError(
      'Invalid X-Signature header format. Expected: t=<timestamp>,v1=<hex>',
      401,
    );
  }

  if (!/^\d+$/.test(timestampStr)) {
    throw new AppError('Invalid webhook timestamp format', 401);
  }

  if (!/^[a-fA-F0-9]+$/.test(signatureHex) || signatureHex.length % 2 !== 0) {
    throw new AppError('Invalid webhook signature format', 401);
  }

  return {
    timestamp: Number.parseInt(timestampStr, 10),
    signatureHex: signatureHex.toLowerCase(),
  };
};

export const computeWebhookSignature = (
  timestamp: number,
  rawBody: Buffer,
  secret: string,
): string => {
  const signedPayload = Buffer.concat([
    Buffer.from(`${timestamp}.`, 'utf8'),
    rawBody,
  ]);
  return crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');
};

export const verifyWebhookSignature = (
  rawBody: Buffer,
  signatureHeader: string | undefined,
  nowMs: number = Date.now(),
): { timestamp: number } => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? env.paymentWebhookSecret;
  if (!secret) {
    throw new AppError(
      'PAYMENT_WEBHOOK_SECRET is not configured on the server',
      500,
      false,
    );
  }

  const { timestamp, signatureHex } = parseSignatureHeader(signatureHeader);

  const toleranceSeconds = env.paymentWebhookToleranceSeconds;
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    throw new AppError('Webhook timestamp is stale or outside tolerance', 401);
  }

  const expectedHex = computeWebhookSignature(timestamp, rawBody, secret);
  const actualBuf = Buffer.from(signatureHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  if (
    actualBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(actualBuf, expectedBuf)
  ) {
    throw new AppError('Invalid webhook signature', 401);
  }

  return { timestamp };
};
