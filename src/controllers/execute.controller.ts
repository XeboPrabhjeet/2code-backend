import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../config/env';
import { executor } from '../services/executor';
import { getRoomOrThrow, isAdmitted } from '../services/room.service';
import { emitToRoom } from '../realtime/io';
import { SERVER_EVENTS } from '../realtime/events';
import { badRequest, conflict, forbidden } from '../utils/httpError';
import { childLogger } from '../utils/logger';

const log = childLogger('execute');

const executeSchema = z.object({
  source: z.string().max(env.executor.maxSourceBytes, 'Source file is too large'),
  stdin: z.string().max(64 * 1024).optional().default(''),
});

/* Compiling is expensive, so a room gets one run at a time and a short cooldown. */
const MIN_INTERVAL_MS = 1_000;
const runningRooms = new Set<string>();
const lastRunAt = new Map<string, number>();

export async function postExecute(req: Request, res: Response): Promise<void> {
  const parsed = executeSchema.safeParse(req.body);

  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid request body');
  }

  const { roomId, participantId } = req.auth!;
  const { source, stdin } = parsed.data;

  /* Confirms the room still exists and refuses runs against an expired one. */
  const room = await getRoomOrThrow(roomId);

  /* A removed participant's token is still signed, so check they're still in. */
  if (!isAdmitted(room, participantId)) {
    throw forbidden('You are not in this room');
  }

  if (runningRooms.has(roomId)) {
    throw conflict('A run is already in progress for this room');
  }

  const since = Date.now() - (lastRunAt.get(roomId) ?? 0);

  if (since < MIN_INTERVAL_MS) {
    throw conflict('Slow down — wait a moment before running again');
  }

  runningRooms.add(roomId);
  lastRunAt.set(roomId, Date.now());

  emitToRoom(room.roomId, SERVER_EVENTS.runStarted, { startedBy: participantId });

  try {
    const result = await executor.run({ source, stdin });

    log.info(
      { roomId, participantId, status: result.status, timeMs: result.timeMs, exitCode: result.exitCode },
      'run finished',
    );

    emitToRoom(room.roomId, SERVER_EVENTS.runResult, { result, startedBy: participantId });

    res.status(200).json({ result });
  } finally {
    runningRooms.delete(roomId);
  }
}
