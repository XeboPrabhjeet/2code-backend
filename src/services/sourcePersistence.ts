import { RoomModel } from '../models/room.model';
import { childLogger } from '../utils/logger';

const log = childLogger('persistence');

/* Keystrokes arrive continuously but Mongo only needs the settled text. */
const DEBOUNCE_MS = 1_500;

interface PendingSave {
  source: string;
  timer: NodeJS.Timeout;
}

const pending = new Map<string, PendingSave>();

async function write(roomId: string, source: string): Promise<void> {
  /* No write-lock check here on purpose. The socket handler already refused
     the edit if the sender didn't hold the lock, so re-checking at flush time
     would throw away edits that were legitimate when they were made. */
  await RoomModel.updateOne(
    { roomId },
    { $set: { source, lastActiveAt: new Date() } },
  );
}

export function scheduleSourceSave(roomId: string, source: string): void {
  const existing = pending.get(roomId);

  if (existing) clearTimeout(existing.timer);

  const timer = setTimeout(() => {
    void flushSourceSave(roomId);
  }, DEBOUNCE_MS);

  pending.set(roomId, { source, timer });
}

/* The room is being deleted: drop unsaved text so a late flush can't touch it. */
export function discardSourceSave(roomId: string): void {
  const entry = pending.get(roomId);

  if (!entry) return;

  clearTimeout(entry.timer);
  pending.delete(roomId);
}

/* Must be awaited before the write lock moves, or the outgoing editor's last
   keystrokes are lost. */
export async function flushSourceSave(roomId: string): Promise<void> {
  const entry = pending.get(roomId);

  if (!entry) return;

  clearTimeout(entry.timer);
  pending.delete(roomId);

  try {
    await write(roomId, entry.source);
  } catch (err) {
    log.error({ err, roomId }, 'failed to persist room source');
  }
}
