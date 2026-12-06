import type { Request, Response } from 'express';
import { z } from 'zod';

import { badRequest, forbidden } from '../utils/httpError';
import {
  applyPresenceRules,
  createRoom,
  getRoomOrThrow,
  isAdmitted,
  joinRoom,
  toPublicRoom,
} from '../services/room.service';
import { env } from '../config/env';
import { emitToRoom } from '../realtime/io';
import { SERVER_EVENTS } from '../realtime/events';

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
  const { room, token, participantId } = await createRoom(name, req.userId ?? null);

  res.status(201).json({
    token,
    participantId,
    room: toPublicRoom(room),
  });
}

export async function postJoinRoom(req: Request, res: Response): Promise<void> {
  const { name } = parseIdentity(req.body);
  const { room, token, participantId, removedIds } = await joinRoom(
    req.params.roomId,
    name,
    req.userId ?? null,
  );
  const publicRoom = toPublicRoom(room);

  /* Joining may have cleared out a guest who had been gone for a while. */
  for (const removedId of removedIds) {
    emitToRoom(room.roomId, SERVER_EVENTS.participantRemoved, {
      room: publicRoom,
      participantId: removedId,
      reason: 'timeout',
    });
  }

  res.status(200).json({
    token,
    participantId,
    room: toPublicRoom(room),
  });
}

/* Unauthenticated pre-flight so the join screen can say "full" before asking for a name. */
export async function getRoomSummary(req: Request, res: Response): Promise<void> {
  const room = await getRoomOrThrow(req.params.roomId);

  /* Count a guest who has been gone past the grace period as an open seat.
     This only adjusts the in-memory copy; joining applies it for real. */
  applyPresenceRules(room);

  res.status(200).json({
    roomId: room.roomId,
    participantCount: room.participants.length,
    capacity: env.roomCapacity,
    isFull: room.participants.length >= env.roomCapacity,
  });
}

export async function getRoomState(req: Request, res: Response): Promise<void> {
  const room = await getRoomOrThrow(req.params.roomId);

  /* Someone still in the lobby must not see the code yet. */
  if (!isAdmitted(room, req.auth!.participantId)) {
    throw forbidden('Wait for the owner to let you in');
  }

  res.status(200).json({ room: toPublicRoom(room) });
}
