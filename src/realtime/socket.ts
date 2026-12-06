import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';

import { env } from '../config/env';
import {
  PRESENCE_GRACE_MS,
  admitGuest,
  closeRoom,
  enforcePresence,
  getRoomOrThrow,
  reclaimEdit,
  removeGuest,
  requestEdit,
  respondToEditRequest,
  saveStdin,
  setConnected,
  toPublicRoom,
} from '../services/room.service';
import { scheduleSourceSave } from '../services/sourcePersistence';
import { childLogger } from '../utils/logger';
import { verifyRoomToken, type RoomTokenPayload } from '../utils/token';
import { CLIENT_EVENTS, SERVER_EVENTS } from './events';
import { setIo } from './io';

const log = childLogger('socket');

interface SocketAuth extends RoomTokenPayload {}

function fail(socket: Socket, err: unknown): void {
  const message = err instanceof Error ? err.message : 'Something went wrong';
  log.warn({ err, socketId: socket.id }, 'socket handler failed');
  socket.emit(SERVER_EVENTS.errorMessage, { message });
}

type Ack = (result: { ok: true } | { ok: false; message: string }) => void;

const toAck = (value: unknown): Ack =>
  typeof value === 'function' ? (value as Ack) : () => undefined;

/* Guests waiting for the owner sit in this side channel, not the room itself,
   so they receive nothing about the code until they're let in. */
const lobbyOf = (roomId: string) => `lobby:${roomId}`;

/* Sockets (room or lobby) that belong to one participant; they may have two tabs. */
async function socketsOf(io: Server, roomId: string, participantId: string) {
  const sockets = await io.in([roomId, lobbyOf(roomId)]).fetchSockets();

  return sockets.filter(
    (s) => (s.data.auth as SocketAuth | undefined)?.participantId === participantId,
  );
}

/* One pending presence check per participant; re-arming replaces the old one. */
const presenceTimers = new Map<string, NodeJS.Timeout>();

function schedulePresenceCheck(io: Server, roomId: string, participantId: string): void {
  const key = `${roomId}:${participantId}`;

  clearTimeout(presenceTimers.get(key));
  presenceTimers.set(
    key,
    setTimeout(() => {
      presenceTimers.delete(key);
      void runPresenceCheck(io, roomId);
    }, PRESENCE_GRACE_MS + 1_000),
  );
}

function cancelPresenceCheck(roomId: string, participantId: string): void {
  const key = `${roomId}:${participantId}`;

  clearTimeout(presenceTimers.get(key));
  presenceTimers.delete(key);
}

async function runPresenceCheck(io: Server, roomId: string): Promise<void> {
  try {
    const result = await enforcePresence(roomId);

    if (!result) return;

    const { room, outcome } = result;
    const publicRoom = toPublicRoom(room);

    for (const participantId of outcome.removedIds) {
      io.to(roomId).emit(SERVER_EVENTS.participantRemoved, {
        room: publicRoom,
        participantId,
        reason: 'timeout',
      });
    }

    if (outcome.newEditorId) {
      io.to(roomId).emit(SERVER_EVENTS.editChanged, { room: publicRoom, requesterId: null });

      for (const s of await socketsOf(io, roomId, outcome.newEditorId)) {
        s.emit(SERVER_EVENTS.notice, {
          message: 'The owner has been offline for 2 minutes, so edit access passed to you.',
        });
      }
    }
  } catch (err) {
    log.error({ err, roomId }, 'presence check failed');
  }
}


export function createSocketServer(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: env.corsOrigin, credentials: true },
  });

  /* The same JWT that authorises REST calls authorises the socket. */
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    const payload = token ? verifyRoomToken(token) : null;

    if (!payload) {
      next(new Error('Invalid or missing room token'));
      return;
    }

    socket.data.auth = payload satisfies SocketAuth;
    next();
  });

  io.on('connection', async (socket) => {
    const { roomId, participantId, role } = socket.data.auth as SocketAuth;

    log.debug({ roomId, participantId, role, socketId: socket.id }, 'connected');

    try {
      cancelPresenceCheck(roomId, participantId);

      const result = await setConnected(roomId, participantId, true);

      if (result.status === 'no-room') {
        socket.emit(SERVER_EVENTS.roomClosed, { reason: 'gone' });
        socket.disconnect(true);
        return;
      }

      if (result.status === 'not-member') {
        socket.emit(SERVER_EVENTS.roomRemoved, { reason: 'not-member' });
        socket.disconnect(true);
        return;
      }

      const { room } = result;
      const self = room.participants.find((p) => p.participantId === participantId);

      if (self && self.admitted === false) {
        /* Waiting room: only the owner's name, and a way to give up. */
        const owner = room.participants.find((p) => p.participantId === room.ownerId);

        socket.join(lobbyOf(roomId));
        socket.emit(SERVER_EVENTS.lobbyState, { roomId, ownerName: owner?.name ?? 'The owner' });
        /* The owner's copy of the room now lists them as waiting, which opens the prompt. */
        io.to(roomId).emit(SERVER_EVENTS.participantJoined, { room: toPublicRoom(room) });
        registerLobbyHandlers();
        return;
      }

      socket.join(roomId);
      socket.emit(SERVER_EVENTS.roomState, { room: toPublicRoom(room), you: participantId });
      socket.to(roomId).emit(SERVER_EVENTS.participantJoined, { room: toPublicRoom(room) });

      /* Catches rules that came due while nobody was connected to act on them,
         e.g. the owner's 2 minutes ran out while the guest was offline too,
         or the server restarted and lost its timers. */
      void runPresenceCheck(io, roomId);
    } catch (err) {
      fail(socket, err);
      return;
    }

    /* A lobby socket only gets leave + disconnect. Once admitted it is
       disconnected and the client reconnects as a full member. */
    function registerLobbyHandlers() {
      socket.on(CLIENT_EVENTS.roomLeave, async (_payload: unknown, rawAck?: unknown) => {
        const ack = toAck(rawAck);

        try {
          const updated = await removeGuest(roomId, participantId);

          ack({ ok: true });
          io.to(roomId).emit(SERVER_EVENTS.participantRemoved, {
            room: toPublicRoom(updated),
            participantId,
            reason: 'cancelled',
          });

          for (const s of await socketsOf(io, roomId, participantId)) s.disconnect(true);
        } catch (err) {
          ack({ ok: false, message: err instanceof Error ? err.message : 'Could not leave' });
        }
      });

      socket.on('disconnect', onDisconnect);
    }

    socket.on(CLIENT_EVENTS.joinRespond, async (
      payload: { participantId?: string; admit?: boolean },
      rawAck?: unknown,
    ) => {
      const ack = toAck(rawAck);
      const guestId = payload?.participantId;

      try {
        if (!guestId) throw new Error('Nobody to respond to');

        if (payload?.admit) {
          const updated = await admitGuest(roomId, participantId, guestId);

          ack({ ok: true });
          io.to(roomId).emit(SERVER_EVENTS.participantJoined, { room: toPublicRoom(updated) });

          /* Their client reconnects straight away and comes back as a member. */
          for (const s of await socketsOf(io, roomId, guestId)) {
            s.emit(SERVER_EVENTS.joinAdmitted, {});
            s.disconnect(true);
          }

          return;
        }

        const room = await getRoomOrThrow(roomId);

        if (room.ownerId !== participantId) throw new Error('Only the room owner can answer');

        const updated = await removeGuest(roomId, guestId);

        ack({ ok: true });

        for (const s of await socketsOf(io, roomId, guestId)) {
          s.emit(SERVER_EVENTS.joinRejected, {});
          s.disconnect(true);
        }

        io.to(roomId).emit(SERVER_EVENTS.participantRemoved, {
          room: toPublicRoom(updated),
          participantId: guestId,
          reason: 'rejected',
        });
      } catch (err) {
        ack({ ok: false, message: err instanceof Error ? err.message : 'Could not answer' });
      }
    });

    socket.on(CLIENT_EVENTS.codeChange, async (payload: { source?: string; changes?: unknown }) => {
      const source = payload?.source;

      if (typeof source !== 'string') return;

      if (source.length > env.executor.maxSourceBytes) {
        socket.emit(SERVER_EVENTS.errorMessage, { message: 'File is too large to sync' });
        return;
      }

      try {
        const room = await getRoomOrThrow(roomId);

        /* Authoritative check: a client that lost the lock cannot write. */
        if (room.editorId !== participantId) {
          socket.emit(SERVER_EVENTS.errorMessage, {
            message: 'You do not have edit access',
          });
          socket.emit(SERVER_EVENTS.codeUpdate, { source: room.source, changes: null });
          return;
        }

        socket.to(roomId).emit(SERVER_EVENTS.codeUpdate, {
          source,
          changes: payload.changes ?? null,
        });

        scheduleSourceSave(roomId, source);
      } catch (err) {
        fail(socket, err);
      }
    });

    socket.on(CLIENT_EVENTS.stdinChange, async (payload: { stdin?: string }) => {
      if (typeof payload?.stdin !== 'string') return;

      socket.to(roomId).emit(SERVER_EVENTS.stdinUpdate, { stdin: payload.stdin });
      await saveStdin(roomId, payload.stdin).catch(() => undefined);
    });

    socket.on(CLIENT_EVENTS.editRequest, async () => {
      try {
        const room = await requestEdit(roomId, participantId);
        io.to(roomId).emit(SERVER_EVENTS.editRequested, {
          room: toPublicRoom(room),
          requesterId: participantId,
        });
      } catch (err) {
        fail(socket, err);
      }
    });

    socket.on(CLIENT_EVENTS.editRespond, async (payload: { grant?: boolean }) => {
      try {
        const { room, requesterId } = await respondToEditRequest(
          roomId,
          participantId,
          Boolean(payload?.grant),
        );

        const event = payload?.grant ? SERVER_EVENTS.editChanged : SERVER_EVENTS.editDenied;
        io.to(roomId).emit(event, { room: toPublicRoom(room), requesterId });
      } catch (err) {
        fail(socket, err);
      }
    });

    socket.on(CLIENT_EVENTS.editRelease, async () => {
      try {
        const room = await reclaimEdit(roomId, participantId);
        io.to(roomId).emit(SERVER_EVENTS.editChanged, {
          room: toPublicRoom(room),
          requesterId: null,
        });
      } catch (err) {
        fail(socket, err);
      }
    });

    socket.on(CLIENT_EVENTS.mediaState, (payload: { camera?: boolean; mic?: boolean }) => {
      socket.to(roomId).emit(SERVER_EVENTS.mediaState, {
        participantId,
        camera: Boolean(payload?.camera),
        mic: Boolean(payload?.mic),
      });
    });

    /* WebRTC is peer-to-peer; the server only introduces the two sides.
       The owner is the impolite peer and always creates the offer. */
    socket.on(CLIENT_EVENTS.rtcReady, () => {
      socket.to(roomId).emit(SERVER_EVENTS.rtcPeerReady, { participantId, role });
    });

    socket.on(CLIENT_EVENTS.rtcSignal, (payload: unknown) => {
      socket.to(roomId).emit(SERVER_EVENTS.rtcSignal, payload);
    });

    /* Guest: give up the seat. Owner: end the room for everyone, code included. */
    socket.on(CLIENT_EVENTS.roomLeave, async (_payload: unknown, rawAck?: unknown) => {
      const ack = toAck(rawAck);

      try {
        const room = await getRoomOrThrow(roomId);

        if (room.ownerId === participantId) {
          await closeRoom(roomId);
          ack({ ok: true });
          socket.to([roomId, lobbyOf(roomId)]).emit(SERVER_EVENTS.roomClosed, { reason: 'owner-left' });
          io.in([roomId, lobbyOf(roomId)]).disconnectSockets(true);
          log.info({ roomId }, 'owner closed the room');
          return;
        }

        const updated = await removeGuest(roomId, participantId);

        ack({ ok: true });
        io.to(roomId).emit(SERVER_EVENTS.participantRemoved, {
          room: toPublicRoom(updated),
          participantId,
          reason: 'left',
        });

        for (const s of await socketsOf(io, roomId, participantId)) s.disconnect(true);
      } catch (err) {
        ack({ ok: false, message: err instanceof Error ? err.message : 'Could not leave the room' });
      }
    });

    socket.on(CLIENT_EVENTS.roomKick, async (payload: { participantId?: string }, rawAck?: unknown) => {
      const ack = toAck(rawAck);
      const targetId = payload?.participantId;

      try {
        const room = await getRoomOrThrow(roomId);

        if (room.ownerId !== participantId) {
          ack({ ok: false, message: 'Only the room owner can remove people' });
          return;
        }

        if (!targetId || targetId === participantId) {
          ack({ ok: false, message: 'Pick someone else to remove' });
          return;
        }

        const updated = await removeGuest(roomId, targetId);

        ack({ ok: true });

        for (const s of await socketsOf(io, roomId, targetId)) {
          s.emit(SERVER_EVENTS.roomRemoved, { reason: 'kicked' });
          s.disconnect(true);
        }

        io.to(roomId).emit(SERVER_EVENTS.participantRemoved, {
          room: toPublicRoom(updated),
          participantId: targetId,
          reason: 'kicked',
        });
      } catch (err) {
        ack({ ok: false, message: err instanceof Error ? err.message : 'Could not remove them' });
      }
    });

    socket.on('disconnect', onDisconnect);

    async function onDisconnect(reason: string) {
      log.debug({ roomId, participantId, reason }, 'disconnected');
      try {
        /* Another tab of theirs is still here, so they haven't really gone. */
        if ((await socketsOf(io, roomId, participantId)).length > 0) return;

        const result = await setConnected(roomId, participantId, false);

        if (result.status === 'ok') {
          socket.to(roomId).emit(SERVER_EVENTS.participantLeft, {
            room: toPublicRoom(result.room),
            participantId,
          });
          schedulePresenceCheck(io, roomId, participantId);
        }
      } catch (err) {
        log.error({ err, roomId, participantId }, 'disconnect cleanup failed');
      }
    }
  });

  setIo(io);

  return io;
}
