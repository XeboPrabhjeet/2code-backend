import type { Request, Response } from 'express';
import { z } from 'zod';

import { badRequest } from '../utils/httpError';
import {
  createRoom,
  getRoomOrThrow,
  joinRoom,
  toPublicRoom,
} from '../services/room.service';
import { env } from '../config/env';

const identitySchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(40),
});

function parseIdentity(body: unknown): { name: string } {
  const parsed = identitySchema.safeParse(body);

  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid request body');
  }

  return parsed.data;
}

export async function postRoom(req: Request, res: Response): Promise<void> {
  const { name } = parseIdentity(req.body);
  const { room, token, participantId } = await createRoom(name);

  res.status(201).json({
    token,
    participantId,
    room: toPublicRoom(room),
  });
}

export async function postJoinRoom(req: Request, res: Response): Promise<void> {
  const { name } = parseIdentity(req.body);
  const { room, token, participantId } = await joinRoom(req.params.roomId, name);

  res.status(200).json({
    token,
    participantId,
    room: toPublicRoom(room),
  });
}

/* Unauthenticated pre-flight so the join screen can say "full" before asking for a name. */
export async function getRoomSummary(req: Request, res: Response): Promise<void> {
  const room = await getRoomOrThrow(req.params.roomId);

  res.status(200).json({
    roomId: room.roomId,
    participantCount: room.participants.length,
    capacity: env.roomCapacity,
    isFull: room.participants.length >= env.roomCapacity,
  });
}

export async function getRoomState(req: Request, res: Response): Promise<void> {
  const room = await getRoomOrThrow(req.params.roomId);

  res.status(200).json({ room: toPublicRoom(room) });
}
