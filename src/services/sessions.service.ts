import { env } from '../config/env';
import { RoomModel, type Participant, type RoomDoc } from '../models/room.model';
import { UserModel } from '../models/user.model';
import { emitToRoom } from '../realtime/io';
import { SERVER_EVENTS } from '../realtime/events';
import { forbidden, notFound } from '../utils/httpError';
import { signRoomToken } from '../utils/token';
import { getHistory, logEvent, setHistoryExpiry } from './sessionLog.service';
import { toPublicRoom } from './room.service';

export interface SessionSummary {
  roomId: string;
  role: 'owner' | 'guest';
  status: 'active' | 'ended';
  ownerName: string;
  memberNames: string[];
  createdAt: Date;
  lastActiveAt: Date;
  endedAt: Date | null;
  saved: boolean;
  /* When an ended, unsaved session will be deleted. */
  expiresAt: Date | null;
  /* Code was not kept: a guest room that ended (shown so the list explains it). */
  stats: { linesAdded: number; linesRemoved: number; runs: number; failedRuns: number };
  /* Only your most recent session can be rejoined. */
  canRejoin: boolean;
}

const retentionDate = () =>
  new Date(Date.now() + env.endedSessionRetentionDays * 24 * 60 * 60 * 1000);

function roleOf(room: RoomDoc, userId: string): 'owner' | 'guest' {
  return room.ownerUserId === userId ? 'owner' : 'guest';
}

function summarize(room: RoomDoc, userId: string, latest: boolean): SessionSummary {
  const owner = room.participants.find((p: Participant) => p.participantId === room.ownerId);
  const role = roleOf(room, userId);

  return {
    roomId: room.roomId,
    role,
    status: room.status,
    ownerName: owner?.name ?? room.memberNames[0] ?? 'Unknown',
    memberNames: [...room.memberNames],
    createdAt: room.get('createdAt') as Date,
    lastActiveAt: room.lastActiveAt,
    endedAt: room.endedAt ?? null,
    saved: room.savedByUserIds.includes(userId),
    expiresAt: room.expiresAt ?? null,
    stats: {
      linesAdded: room.stats?.linesAdded ?? 0,
      linesRemoved: room.stats?.linesRemoved ?? 0,
      runs: room.stats?.runs ?? 0,
      failedRuns: room.stats?.failedRuns ?? 0,
    },
    /* Owners can reopen their last session even after ending it; guests can
       only go back while it's still running. */
    canRejoin: latest && (room.status === 'active' || role === 'owner'),
  };
}

export async function listSessions(userId: string): Promise<SessionSummary[]> {
  const rooms = await RoomModel.find({ memberUserIds: userId }).sort({ lastActiveAt: -1 }).limit(100);

  return rooms.map((room, index) => summarize(room, userId, index === 0));
}

async function memberRoomOrThrow(roomId: string, userId: string): Promise<RoomDoc> {
  const room = await RoomModel.findOne({ roomId: roomId.toUpperCase() });

  if (!room || !room.memberUserIds.includes(userId)) {
    throw notFound('That session does not exist or was deleted');
  }

  return room;
}

async function isLatest(room: RoomDoc, userId: string): Promise<boolean> {
  const latest = await RoomModel.findOne({ memberUserIds: userId }, { roomId: 1 })
    .sort({ lastActiveAt: -1 })
    .lean();

  return latest?.roomId === room.roomId;
}

/* Everything the history view needs: summary, final code, and the timeline. */
export async function getSessionDetail(roomId: string, userId: string) {
  const room = await memberRoomOrThrow(roomId, userId);

  return {
    session: summarize(room, userId, await isLatest(room, userId)),
    source: room.source,
    stdin: room.stdin,
    events: await getHistory(room.roomId),
  };
}

export type RejoinResult =
  | { kind: 'token'; roomId: string; token: string; participantId: string; name: string }
  /* They no longer have a seat; they go through the invite flow (lobby) again. */
  | { kind: 'join'; roomId: string };

export async function rejoinSession(roomId: string, userId: string): Promise<RejoinResult> {
  const room = await memberRoomOrThrow(roomId, userId);

  if (!(await isLatest(room, userId))) {
    throw forbidden('Only your most recent session can be rejoined');
  }

  const role = roleOf(room, userId);

  if (role === 'owner') {
    if (room.status === 'ended') {
      /* Reopen: same link, same code, history continues. */
      room.status = 'active';
      room.endedAt = null;
      room.expiresAt = null;
      room.lastActiveAt = new Date();
      await room.save();
      await setHistoryExpiry(room.roomId, null);

      const owner = room.participants.find((p: Participant) => p.participantId === room.ownerId);

      logEvent(room.roomId, 'session.reopened', `${owner?.name ?? 'The owner'} reopened the session`, owner?.name ?? null);
    }

    const owner = room.participants.find((p: Participant) => p.participantId === room.ownerId);

    if (!owner) throw notFound('The owner seat for this session is missing');

    return {
      kind: 'token',
      roomId: room.roomId,
      participantId: owner.participantId,
      name: owner.name,
      token: signRoomToken({
        roomId: room.roomId,
        participantId: owner.participantId,
        role: 'owner',
        userId,
      }),
    };
  }

  if (room.status === 'ended') throw forbidden('The owner ended this session');

  const seat = room.participants.find((p: Participant) => p.userId === userId);

  if (!seat) return { kind: 'join', roomId: room.roomId };

  return {
    kind: 'token',
    roomId: room.roomId,
    participantId: seat.participantId,
    name: seat.name,
    token: signRoomToken({
      roomId: room.roomId,
      participantId: seat.participantId,
      role: 'guest',
      userId,
    }),
  };
}

/* Save (archive) or unsave a session for this account. A saved session is
   never auto-deleted; this also makes a guest room survive its owner leaving. */
export async function setSaved(roomId: string, userId: string, saved: boolean) {
  const room = await memberRoomOrThrow(roomId, userId);
  const user = await UserModel.findById(userId, { name: 1 }).lean();
  const name = user?.name ?? 'Someone';

  const ids = new Set(room.savedByUserIds);

  if (saved) ids.add(userId);
  else ids.delete(userId);

  room.savedByUserIds = [...ids];

  if (saved) room.ephemeral = false;
  if (room.status === 'ended') room.expiresAt = room.savedByUserIds.length ? null : retentionDate();

  await room.save();
  await setHistoryExpiry(room.roomId, room.status === 'ended' ? (room.expiresAt ?? null) : null);

  logEvent(
    room.roomId,
    saved ? 'session.saved' : 'session.unsaved',
    saved ? `${name} saved this session` : `${name} removed this session from saved`,
    name,
  );

  if (room.status === 'active') {
    emitToRoom(room.roomId, SERVER_EVENTS.roomUpdated, { room: toPublicRoom(room) });
  }

  return summarize(room, userId, await isLatest(room, userId));
}
