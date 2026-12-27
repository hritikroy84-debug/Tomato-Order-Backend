import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type { AuthenticatedUser } from '../types/auth';
import { verifyAccessToken } from '../utils/jwt';
import { orderIdParamSchema } from '../validators/order.validator';

let io: SocketIOServer | null = null;

export const getUserRoom = (userId: string): string => `user:${userId}`;
export const getOrderRoom = (orderId: string): string => `order:${orderId}`;

const extractSocketToken = (socket: Socket): string | null => {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim()) {
    return authToken.trim();
  }

  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const token = header.slice('Bearer '.length).trim();
    return token || null;
  }

  return null;
};

export interface SubscribePayload {
  orderId: string;
}

export type SubscribeAck = (response: {
  ok: boolean;
  snapshot?: unknown;
  error?: string;
}) => void;

export const initSocketServer = (httpServer: HttpServer): SocketIOServer => {
  if (io) {
    return io;
  }

  io = new SocketIOServer(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  io.use((socket, next) => {
    const token = extractSocketToken(socket);
    if (!token) {
      next(new Error('Authentication token is required'));
      return;
    }

    try {
      const payload = verifyAccessToken(token);
      socket.data.user = {
        id: payload.sub,
        role: payload.role,
      } satisfies AuthenticatedUser;
      next();
    } catch {
      next(new Error('Invalid or expired authentication token'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthenticatedUser | undefined;
    if (!user?.id) {
      socket.disconnect(true);
      return;
    }

    void socket.join(getUserRoom(user.id));

    socket.on(
      'order:subscribe',
      async (payload: SubscribePayload, ack?: SubscribeAck) => {
        try {
          const parsed = orderIdParamSchema.parse({ id: payload?.orderId });
          const { getOrderTrackingSnapshot } = await import(
            '../services/tracking.service'
          );
          const snapshot = await getOrderTrackingSnapshot(parsed.id, user);

          await socket.join(getOrderRoom(parsed.id));
          socket.emit('order:tracking:snapshot', snapshot);

          if (typeof ack === 'function') {
            ack({ ok: true, snapshot });
          }
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Unable to subscribe to order';
          socket.emit('order:error', {
            orderId: payload?.orderId,
            message,
          });
          if (typeof ack === 'function') {
            ack({ ok: false, error: message });
          }
        }
      },
    );

    socket.on('order:unsubscribe', (payload: SubscribePayload) => {
      const result = orderIdParamSchema.safeParse({ id: payload?.orderId });
      if (result.success) {
        void socket.leave(getOrderRoom(result.data.id));
      }
    });
  });

  return io;
};

export const emitToUser = (
  userId: string,
  event: string,
  payload: Record<string, unknown>,
): void => {
  if (!io) {
    return;
  }
  io.to(getUserRoom(userId)).emit(event, payload);
};

export const emitToOrder = (
  orderId: string,
  event: string,
  payload: Record<string, unknown>,
): void => {
  if (!io) {
    return;
  }
  io.to(getOrderRoom(orderId)).emit(event, payload);
};

export const closeSocketServer = async (): Promise<void> => {
  if (!io) {
    return;
  }
  const server = io;
  io = null;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
};
