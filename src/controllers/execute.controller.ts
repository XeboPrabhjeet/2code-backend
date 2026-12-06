import type { Request, Response } from 'express';
import { z } from 'zod';

import { env } from '../config/env';
import { executor } from '../services/executor';
import { RoomModel } from '../models/room.model';
import { getRoomOrThrow, isAdmitted } from '../services/room.service';
import { logEvent } from '../services/sessionLog.service';
import { emitToRoom } from '../realtime/io';
import { SERVER_EVENTS } from '../realtime/events';
import { badRequest, conflict, forbidden } from '../utils/httpError';
import { childLogger } from '../utils/logger';

const log = childLogger('execute');

const RUN_FAILURE_COPY: Record<string, string> = {
  compile_error: 'compile error',
  runtime_error: 'runtime error',
  timeout: 'timed out',
  internal_error: 'the runner failed',
};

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

  if (room.status === 'ended') throw forbidden('This session has ended');

  const runnerName =
    room.participants.find((p) => p.participantId === participantId)?.name ?? 'Someone';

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

    const failed = result.status !== 'success' || (result.exitCode ?? 0) !== 0;

    logEvent(
      roomId,
      failed ? 'run.failed' : 'run.success',
      failed
        ? `${runnerName} ran the code: ${RUN_FAILURE_COPY[result.status] ?? `exited with code ${result.exitCode}`}`
        : `${runnerName} ran the code successfully (${result.timeMs} ms)`,
      runnerName,
      { status: result.status, exitCode: result.exitCode, timeMs: result.timeMs },
    );
    void RoomModel.updateOne(
      { roomId },
      { $inc: { 'stats.runs': 1, 'stats.failedRuns': failed ? 1 : 0 } },
    ).catch(() => undefined);

    res.status(200).json({ result });
  } finally {
    runningRooms.delete(roomId);
  }
}
