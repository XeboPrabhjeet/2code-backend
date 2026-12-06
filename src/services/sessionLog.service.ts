import { RoomModel } from '../models/room.model';
import { SessionEventModel } from '../models/sessionEvent.model';
import { childLogger } from '../utils/logger';

const log = childLogger('session-log');

/* History for a guest room only needs to live as long as the room (a day idle). */
const GUEST_HISTORY_MS = 2 * 24 * 60 * 60 * 1000;

/* Rooms whose history should never expire on its own (account rooms that
   are active or saved). Cached so logging doesn't read the room every time. */
const expiryCache = new Map<string, Date | null>();

async function expiryFor(roomId: string): Promise<Date | null> {
  if (expiryCache.has(roomId)) return expiryCache.get(roomId)!;

  const room = await RoomModel.findOne({ roomId }, { ephemeral: 1, expiresAt: 1 }).lean();
  const expiry = !room
    ? new Date(Date.now() + GUEST_HISTORY_MS)
    : room.ephemeral
      ? new Date(Date.now() + GUEST_HISTORY_MS)
      : (room.expiresAt ?? null);

  /* Rooms reaped by Mongo's TTL never tell us, so keep the cache bounded. */
  if (expiryCache.size > 5_000) expiryCache.clear();
  expiryCache.set(roomId, expiry);

  return expiry;
}

/* Called whenever a session's retention changes (ended, saved, reopened). */
export async function setHistoryExpiry(roomId: string, expiresAt: Date | null): Promise<void> {
  expiryCache.set(roomId, expiresAt);
  await SessionEventModel.updateMany({ roomId }, { $set: { expiresAt } });
}

export async function deleteHistory(roomId: string): Promise<void> {
  expiryCache.delete(roomId);
  codeBursts.forEach((_burst, key) => key.startsWith(`${roomId}:`) && codeBursts.delete(key));
  await SessionEventModel.deleteMany({ roomId });
}

/* Fire-and-forget: a failed history write must never break the room itself. */
export function logEvent(
  roomId: string,
  type: string,
  message: string,
  actorName: string | null = null,
  data: Record<string, unknown> | null = null,
): void {
  void (async () => {
    try {
      await SessionEventModel.create({
        roomId,
        type,
        message,
        actorName,
        data,
        expiresAt: await expiryFor(roomId),
      });
    } catch (err) {
      log.warn({ err, roomId, type }, 'could not write history event');
    }
  })();
}

export async function getHistory(roomId: string) {
  return SessionEventModel.find({ roomId }, { _id: 0, roomId: 0, expiresAt: 0, __v: 0 })
    .sort({ at: 1 })
    .limit(2000)
    .lean();
}

/* --- Code edits ---------------------------------------------------------
   Keystrokes arrive many times a second, so edits are added up per person
   and written as one line ("Asha added 12 lines, removed 3") after a pause. */

interface EditorChange {
  range?: { startLineNumber?: number; endLineNumber?: number };
  text?: string;
}

interface Burst {
  actorName: string;
  added: number;
  removed: number;
  chars: number;
  timer: NodeJS.Timeout;
}

const BURST_IDLE_MS = 8_000;
const codeBursts = new Map<string, Burst>();

const lines = (n: number) => `${n} line${n === 1 ? '' : 's'}`;

function flushBurst(key: string): void {
  const burst = codeBursts.get(key);

  if (!burst) return;

  clearTimeout(burst.timer);
  codeBursts.delete(key);

  const roomId = key.slice(0, key.indexOf(':'));
  const { actorName, added, removed, chars } = burst;

  if (!added && !removed && !chars) return;

  const parts = [added && `added ${lines(added)}`, removed && `removed ${lines(removed)}`].filter(
    Boolean,
  );
  const message = parts.length
    ? `${actorName} ${parts.join(' and ')}`
    : `${actorName} edited code (${chars} character${chars === 1 ? '' : 's'})`;

  logEvent(roomId, 'code.edit', message, actorName, { added, removed, chars });

  if (added || removed) {
    void RoomModel.updateOne(
      { roomId },
      { $inc: { 'stats.linesAdded': added, 'stats.linesRemoved': removed } },
    ).catch(() => undefined);
  }
}

export function trackCodeChange(
  roomId: string,
  participantId: string,
  actorName: string,
  changes: unknown,
): void {
  if (!Array.isArray(changes)) return;

  const key = `${roomId}:${participantId}`;
  let burst = codeBursts.get(key);

  if (burst) {
    clearTimeout(burst.timer);
  } else {
    burst = { actorName, added: 0, removed: 0, chars: 0, timer: setTimeout(() => undefined, 0) };
    codeBursts.set(key, burst);
  }

  for (const change of changes as EditorChange[]) {
    const start = change.range?.startLineNumber ?? 0;
    const end = change.range?.endLineNumber ?? start;
    const text = change.text ?? '';

    burst.removed += Math.max(0, end - start);
    burst.added += (text.match(/\n/g) ?? []).length;
    burst.chars += text.length;
  }

  burst.timer = setTimeout(() => flushBurst(key), BURST_IDLE_MS);
}

/* Write any pending edit summaries now (someone left, the room is ending, …). */
export function flushCodeEdits(roomId: string, participantId?: string): void {
  for (const key of [...codeBursts.keys()]) {
    if (key === `${roomId}:${participantId}` || (!participantId && key.startsWith(`${roomId}:`))) {
      flushBurst(key);
    }
  }
}
