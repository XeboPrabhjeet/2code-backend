import { env } from '../config/env';
import { DEFAULT_CPP_SOURCE, RoomModel, type Participant, type RoomDoc } from '../models/room.model';
import { newParticipantId, newRoomId } from '../utils/ids';
import { conflict, forbidden, notFound } from '../utils/httpError';
import { signRoomToken } from '../utils/token';
import { discardSourceSave, flushSourceSave } from './sourcePersistence';

export interface PublicRoom {
  roomId: string;
  ownerId: string;
  editorId: string;
  pendingEditRequestBy: string | null;
  language: string;
  source: string;
  stdin: string;
  participants: Array<{
    participantId: string;
    name: string;
    role: 'owner' | 'guest';
    connected: boolean;
    admitted: boolean;
  }>;
  capacity: number;
}

export function toPublicRoom(room: RoomDoc): PublicRoom {
  return {
    roomId: room.roomId,
    ownerId: room.ownerId,
    editorId: room.editorId,
    pendingEditRequestBy: room.pendingEditRequestBy ?? null,
    language: room.language,
    source: room.source,
    stdin: room.stdin,
    participants: room.participants.map((p: Participant) => ({
      participantId: p.participantId,
      name: p.name,
      role: p.role,
      connected: p.connected,
      admitted: p.admitted !== false,
    })),
    capacity: env.roomCapacity,
  };
}

export async function getRoomOrThrow(roomId: string): Promise<RoomDoc> {
  const room = await RoomModel.findOne({ roomId: roomId.toUpperCase() });

  if (!room) throw notFound(`Room ${roomId} does not exist or has expired`);

  return room;
}

/* Room codes are short, so a collision is unlikely but not impossible. */
async function allocateRoomId(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = newRoomId();
    const taken = await RoomModel.exists({ roomId: candidate });

    if (!taken) return candidate;
  }

  throw conflict('Could not allocate a free room code, please retry');
}

export async function createRoom(name: string) {
  const roomId = await allocateRoomId();
  const ownerId = newParticipantId();

  const room = await RoomModel.create({
    roomId,
    ownerId,
    editorId: ownerId,
    source: DEFAULT_CPP_SOURCE,
    participants: [{ participantId: ownerId, name, role: 'owner', connected: false }],
  });

  return {
    room,
    token: signRoomToken({ roomId, participantId: ownerId, role: 'owner' }),
    participantId: ownerId,
  };
}

/* How long someone may be offline before the room stops waiting for them. */
export const PRESENCE_GRACE_MS = env.presenceGraceMs;

export interface PresenceOutcome {
  /* Guests dropped from the room after being offline too long. */
  removedIds: string[];
  /* Set when the edit lock moved off an offline owner to this participant. */
  newEditorId: string | null;
}

/* Applies the offline rules to a loaded room (mutates it; caller saves):
   - a guest offline past the grace period loses their seat, freeing it;
   - an owner offline past the grace period while holding the edit lock hands
     it to a connected guest. The owner stays owner and can take it back. */
export function applyPresenceRules(room: RoomDoc, now = Date.now()): PresenceOutcome {
  const expired = (p: Participant) =>
    !p.connected && p.disconnectedAt != null && now - p.disconnectedAt.getTime() >= PRESENCE_GRACE_MS;

  const removedIds = room.participants
    .filter((p: Participant) => p.role === 'guest' && expired(p))
    .map((p: Participant) => p.participantId);

  for (const id of removedIds) dropParticipant(room, id);

  let newEditorId: string | null = null;
  const owner = room.participants.find((p: Participant) => p.participantId === room.ownerId);

  if (owner && expired(owner) && room.editorId === room.ownerId) {
    const heir = room.participants.find(
      (p: Participant) => p.participantId !== room.ownerId && p.connected && p.admitted !== false,
    );

    if (heir) {
      room.editorId = heir.participantId;
      room.pendingEditRequestBy = null;
      newEditorId = heir.participantId;
    }
  }

  return { removedIds, newEditorId };
}

/* Removes someone from the participant list and tidies the lock state. */
function dropParticipant(room: RoomDoc, participantId: string): void {
  const index = room.participants.findIndex((p: Participant) => p.participantId === participantId);

  if (index >= 0) room.participants.splice(index, 1);

  if (room.editorId === participantId) room.editorId = room.ownerId;
  if (room.pendingEditRequestBy === participantId) room.pendingEditRequestBy = null;
}

export async function joinRoom(roomId: string, name: string) {
  const room = await getRoomOrThrow(roomId);
  /* A guest who vanished long ago shouldn't keep the seat taken. */
  const presence = applyPresenceRules(room);

  if (room.participants.length >= env.roomCapacity) {
    if (presence.removedIds.length || presence.newEditorId) await room.save();
    throw conflict('This room is full — a room holds two people');
  }

  const participantId = newParticipantId();

  room.participants.push({
    participantId,
    name,
    role: 'guest',
    connected: false,
    /* They wait in the lobby until the owner lets them in. */
    admitted: false,
    /* Counts as offline until their socket connects, so someone who joins and
       never opens the room doesn't hold the seat forever. */
    disconnectedAt: new Date(),
    joinedAt: new Date(),
  });
  room.lastActiveAt = new Date();

  await room.save();

  return {
    room,
    token: signRoomToken({ roomId: room.roomId, participantId, role: 'guest' }),
    participantId,
    removedIds: presence.removedIds,
  };
}

export type ConnectResult =
  | { status: 'ok'; room: RoomDoc }
  | { status: 'no-room' }
  /* The token is valid but they were removed (kicked, left, or timed out). */
  | { status: 'not-member' };

export async function setConnected(
  roomId: string,
  participantId: string,
  connected: boolean,
): Promise<ConnectResult> {
  /* A disconnect can move the lock, so land their last keystrokes first. */
  if (!connected) await flushSourceSave(roomId);

  const room = await RoomModel.findOne({ roomId });

  if (!room) return { status: 'no-room' };

  const participant = room.participants.find(
    (p: Participant) => p.participantId === participantId,
  );

  if (!participant) return { status: 'not-member' };

  participant.connected = connected;
  participant.disconnectedAt = connected ? null : new Date();
  room.lastActiveAt = new Date();

  /* A disconnecting editor must not hold the lock hostage. */
  if (!connected && room.editorId === participantId && participantId !== room.ownerId) {
    room.editorId = room.ownerId;
  }

  if (!connected && room.pendingEditRequestBy === participantId) {
    room.pendingEditRequestBy = null;
  }

  await room.save();

  return { status: 'ok', room };
}

/* A guest leaves, or the owner removes them. Either way their seat frees up. */
export async function removeGuest(roomId: string, guestId: string): Promise<RoomDoc> {
  await flushSourceSave(roomId);

  const room = await getRoomOrThrow(roomId);
  const guest = room.participants.find((p: Participant) => p.participantId === guestId);

  if (!guest) throw notFound('That person is no longer in the room');
  if (guest.role !== 'guest') throw forbidden('The owner cannot be removed');

  dropParticipant(room, guestId);
  room.lastActiveAt = new Date();
  await room.save();

  return room;
}

/* The owner lets a guest in from the lobby. */
export async function admitGuest(
  roomId: string,
  ownerId: string,
  guestId: string,
): Promise<RoomDoc> {
  const room = await getRoomOrThrow(roomId);

  if (room.ownerId !== ownerId) throw forbidden('Only the room owner can let people in');

  const guest = room.participants.find((p: Participant) => p.participantId === guestId);

  if (!guest) throw notFound('They are no longer waiting to join');

  guest.admitted = true;
  room.lastActiveAt = new Date();
  await room.save();

  return room;
}

/* Whether someone may see and act in the room (not just wait in the lobby). */
export function isAdmitted(room: RoomDoc, participantId: string): boolean {
  const p = room.participants.find((x: Participant) => x.participantId === participantId);

  return Boolean(p && p.admitted !== false);
}

/* The owner leaving ends the room: the code is deleted with it. */
export async function closeRoom(roomId: string): Promise<void> {
  discardSourceSave(roomId);
  await RoomModel.deleteOne({ roomId });
}

/* Re-runs the presence rules against the stored room; null when nothing changed. */
export async function enforcePresence(
  roomId: string,
): Promise<{ room: RoomDoc; outcome: PresenceOutcome } | null> {
  const room = await RoomModel.findOne({ roomId });

  if (!room) return null;

  const outcome = applyPresenceRules(room);

  if (!outcome.removedIds.length && !outcome.newEditorId) return null;

  await room.save();

  return { room, outcome };
}

export async function saveStdin(roomId: string, stdin: string): Promise<void> {
  await RoomModel.updateOne({ roomId }, { $set: { stdin, lastActiveAt: new Date() } });
}

export async function requestEdit(roomId: string, participantId: string): Promise<RoomDoc> {
  const room = await getRoomOrThrow(roomId);

  if (room.editorId === participantId) {
    throw conflict('You already have edit access');
  }

  room.pendingEditRequestBy = participantId;
  room.lastActiveAt = new Date();
  await room.save();

  return room;
}

export async function respondToEditRequest(
  roomId: string,
  responderId: string,
  grant: boolean,
): Promise<{ room: RoomDoc; requesterId: string }> {
  const room = await getRoomOrThrow(roomId);

  if (room.ownerId !== responderId) {
    throw forbidden('Only the room owner can answer edit requests');
  }

  const requesterId = room.pendingEditRequestBy;

  if (!requesterId) throw conflict('There is no pending edit request');

  /* Hand over only after the outgoing editor's buffered text is durable. */
  if (grant) await flushSourceSave(roomId);

  room.pendingEditRequestBy = null;
  if (grant) room.editorId = requesterId;
  room.lastActiveAt = new Date();

  await room.save();

  return { room, requesterId };
}

/* The owner reclaims the lock; a guest hands it back. Both land on the owner. */
export async function reclaimEdit(roomId: string, participantId: string): Promise<RoomDoc> {
  const room = await getRoomOrThrow(roomId);

  const isOwner = room.ownerId === participantId;
  const isCurrentEditor = room.editorId === participantId;

  if (!isOwner && !isCurrentEditor) {
    throw forbidden('Only the owner or the current editor can change the write lock');
  }

  await flushSourceSave(roomId);

  room.editorId = room.ownerId;
  room.pendingEditRequestBy = null;
  room.lastActiveAt = new Date();

  await room.save();

  return room;
}
