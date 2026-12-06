import jwt, { type SignOptions } from 'jsonwebtoken';

import { env } from '../config/env';

export interface RoomTokenPayload {
  roomId: string;
  participantId: string;
  role: 'owner' | 'guest';
  /* The signed-in account behind this seat, if any. */
  userId?: string | null;
}

/* Room and account tokens share a secret, so each carries a type and each
   verifier refuses the other kind. */
const ROOM = 'room';
const ACCOUNT = 'account';

export function signRoomToken(payload: RoomTokenPayload): string {
  return jwt.sign({ ...payload, typ: ROOM }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
  });
}

export function verifyRoomToken(token: string): RoomTokenPayload | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret);

    if (typeof decoded === 'string') return null;

    const { roomId, participantId, role, userId, typ } = decoded as Partial<RoomTokenPayload> & {
      typ?: string;
    };

    /* Tokens issued before accounts existed have no typ; still valid room tokens. */
    if (typ !== undefined && typ !== ROOM) return null;

    if (!roomId || !participantId || (role !== 'owner' && role !== 'guest')) {
      return null;
    }

    return { roomId, participantId, role, userId: userId ?? null };
  } catch {
    return null;
  }
}

export function signAccountToken(userId: string): string {
  return jwt.sign({ sub: userId, typ: ACCOUNT }, env.jwtSecret, {
    expiresIn: env.accountTokenExpiresIn as SignOptions['expiresIn'],
  });
}

export function verifyAccountToken(token: string): string | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret);

    if (typeof decoded === 'string' || decoded.typ !== ACCOUNT || !decoded.sub) return null;

    return decoded.sub;
  } catch {
    return null;
  }
}
