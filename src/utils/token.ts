import jwt, { type SignOptions } from 'jsonwebtoken';

import { env } from '../config/env';

export interface RoomTokenPayload {
  roomId: string;
  participantId: string;
  role: 'owner' | 'guest';
}

export function signRoomToken(payload: RoomTokenPayload): string {
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
  });
}

export function verifyRoomToken(token: string): RoomTokenPayload | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret);

    if (typeof decoded === 'string') return null;

    const { roomId, participantId, role } = decoded as Partial<RoomTokenPayload>;

    if (!roomId || !participantId || (role !== 'owner' && role !== 'guest')) {
      return null;
    }

    return { roomId, participantId, role };
  } catch {
    return null;
  }
}
