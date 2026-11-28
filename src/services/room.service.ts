import { env } from '../config/env';
import { DEFAULT_CPP_SOURCE, RoomModel, type Participant, type RoomDoc } from '../models/room.model';
import { newParticipantId, newRoomId } from '../utils/ids';
import { conflict, forbidden, notFound } from '../utils/httpError';
import { signRoomToken } from '../utils/token';
import { flushSourceSave } from './sourcePersistence';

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

export async function joinRoom(roomId: string, name: string) {
  const room = await getRoomOrThrow(roomId);

  if (room.participants.length >= env.roomCapacity) {
    throw conflict('This room is full — a room holds two people');
  }

  const participantId = newParticipantId();

  room.participants.push({
    participantId,
    name,
    role: 'guest',
    connected: false,
    joinedAt: new Date(),
  });
  room.lastActiveAt = new Date();

  await room.save();

  return {
    room,
    token: signRoomToken({ roomId: room.roomId, participantId, role: 'guest' }),
    participantId,
  };
}

export async function setConnected(
  roomId: string,
  participantId: string,
  connected: boolean,
): Promise<RoomDoc | null> {
  /* A disconnect can move the lock, so land their last keystrokes first. */
  if (!connected) await flushSourceSave(roomId);

  const room = await RoomModel.findOne({ roomId });

  if (!room) return null;

  const participant = room.participants.find(
    (p: Participant) => p.participantId === participantId,
  );

  if (!participant) return null;

  participant.connected = connected;
  room.lastActiveAt = new Date();

  /* A disconnecting editor must not hold the lock hostage. */
  if (!connected && room.editorId === participantId && participantId !== room.ownerId) {
    room.editorId = room.ownerId;
  }

  if (!connected && room.pendingEditRequestBy === participantId) {
    room.pendingEditRequestBy = null;
  }

  await room.save();

  return room;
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
