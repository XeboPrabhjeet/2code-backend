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
import { flushCodeEdits, logEvent, trackCodeChange } from '../services/sessionLog.service';
import { scheduleSourceSave } from '../services/sourcePersistence';
import type { ConnectResult } from '../services/room.service';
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

/* --- Live presence --------------------------------------------------------
   Which sockets each person has open right now, kept in memory and updated
   synchronously on connect/disconnect. The stored "connected" flag is then
   written from this, one write at a time per person, so a slow "went offline"
   save can never land after a newer "came back" and leave them shown offline. */
const liveSockets = new Map<string, Set<string>>();
const presenceQueue = new Map<string, Promise<unknown>>();

const presenceKey = (roomId: string, participantId: string) => `${roomId}:${participantId}`;

function isLive(roomId: string, participantId: string): boolean {
  return (liveSockets.get(presenceKey(roomId, participantId))?.size ?? 0) > 0;
}

function syncPresence(roomId: string, participantId: string): Promise<ConnectResult> {
  const key = presenceKey(roomId, participantId);
  const previous = presenceQueue.get(key) ?? Promise.resolve();

  const run = previous
    .catch(() => undefined)
    .then(async () => {
      let wanted = isLive(roomId, participantId);
      let result = await setConnected(roomId, participantId, wanted);

      /* They connected or left again while we were saving: save the newest state. */
      while (result.status === 'ok' && isLive(roomId, participantId) !== wanted) {
        wanted = isLive(roomId, participantId);
        result = await setConnected(roomId, participantId, wanted);
      }

      return result;
    });

  presenceQueue.set(key, run);
  void run.finally(() => {
    if (presenceQueue.get(key) === run) presenceQueue.delete(key);
  });

  return run;
}

/* People shown as "went offline" in the history, so their return is logged too. */
const loggedOffline = new Set<string>();
/* Last camera/mic state per person, so only real changes are logged. */
const lastMedia = new Map<string, { camera: boolean; mic: boolean }>();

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

    for (const name of outcome.removedNames) {
      logEvent(roomId, 'participant.timeout', `${name} was offline for 2 minutes and lost their seat`, name);
    }

    if (outcome.newEditorId) {
      io.to(roomId).emit(SERVER_EVENTS.editChanged, { room: publicRoom, requesterId: null });

      const heir = room.participants.find((p) => p.participantId === outcome.newEditorId);

      logEvent(
        roomId,
        'edit.auto-transfer',
        `The owner was offline for 2 minutes, so edit access passed to ${heir?.name ?? 'the guest'}`,
      );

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

    const key = presenceKey(roomId, participantId);

    /* Registered before any await, so a disconnect racing this connect sees it. */
    if (!liveSockets.has(key)) liveSockets.set(key, new Set());
    liveSockets.get(key)!.add(socket.id);

    /* Their name, for history lines. Filled in once the room loads. */
    let myName = 'Someone';

    try {
      cancelPresenceCheck(roomId, participantId);

      const result = await syncPresence(roomId, participantId);

      if (result.status === 'no-room') {
        socket.emit(SERVER_EVENTS.roomClosed, { reason: 'gone' });
        socket.disconnect(true);
        return;
      }

      if (result.status === 'ended') {
        socket.emit(SERVER_EVENTS.roomClosed, { reason: 'ended' });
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

      myName = self?.name ?? myName;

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

      if (loggedOffline.delete(key)) {
        logEvent(roomId, 'participant.online', `${myName} came back online`, myName);
      }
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
          logEvent(roomId, 'participant.cancelled', `${myName} stopped waiting to join`, myName);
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
          const guestName = updated.participants.find((p) => p.participantId === guestId)?.name;

          ack({ ok: true });
          logEvent(roomId, 'participant.joined', `${myName} let ${guestName ?? 'a guest'} in`, myName, {
            guest: guestName,
          });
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

        const guestName = room.participants.find((p) => p.participantId === guestId)?.name;
        const updated = await removeGuest(roomId, guestId);

        ack({ ok: true });
        logEvent(roomId, 'participant.rejected', `${myName} declined ${guestName ?? 'a guest'}`, myName);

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
        trackCodeChange(roomId, participantId, myName, payload.changes);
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

        logEvent(roomId, 'edit.requested', `${myName} asked for edit access`, myName);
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

        const requesterName = room.participants.find((p) => p.participantId === requesterId)?.name;

        logEvent(
          roomId,
          payload?.grant ? 'edit.granted' : 'edit.denied',
          payload?.grant
            ? `${myName} gave edit access to ${requesterName ?? 'the guest'}`
            : `${myName} declined ${requesterName ?? 'the guest'}'s edit request`,
          myName,
        );

        const event = payload?.grant ? SERVER_EVENTS.editChanged : SERVER_EVENTS.editDenied;
        io.to(roomId).emit(event, { room: toPublicRoom(room), requesterId });
      } catch (err) {
        fail(socket, err);
      }
    });

    socket.on(CLIENT_EVENTS.editRelease, async () => {
      try {
        flushCodeEdits(roomId);

        const room = await reclaimEdit(roomId, participantId);

        logEvent(
          roomId,
          'edit.returned',
          room.ownerId === participantId
            ? `${myName} took back edit access`
            : `${myName} handed edit access back`,
          myName,
        );
        io.to(roomId).emit(SERVER_EVENTS.editChanged, {
          room: toPublicRoom(room),
          requesterId: null,
        });
      } catch (err) {
        fail(socket, err);
      }
    });

    socket.on(CLIENT_EVENTS.mediaState, (payload: { camera?: boolean; mic?: boolean }) => {
      const camera = Boolean(payload?.camera);
      const mic = Boolean(payload?.mic);
      const before = lastMedia.get(key);

      if (before && before.camera !== camera) {
        logEvent(roomId, 'media.camera', `${myName} turned camera ${camera ? 'on' : 'off'}`, myName);
      }

      if (before && before.mic !== mic) {
        logEvent(roomId, 'media.mic', `${myName} ${mic ? 'unmuted' : 'muted'} their mic`, myName);
      }

      lastMedia.set(key, { camera, mic });

      socket.to(roomId).emit(SERVER_EVENTS.mediaState, { participantId, camera, mic });
    });

    /* WebRTC is peer-to-peer; the server only introduces the two sides.
       The owner is the impolite peer and always creates the offer. */
    socket.on(CLIENT_EVENTS.rtcReady, () => {
      if (!lastMedia.has(key)) {
        logEvent(roomId, 'media.started', `${myName} started their camera and mic`, myName);
        lastMedia.set(key, { camera: true, mic: true });
      }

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
          const outcome = await closeRoom(roomId, myName);

          ack({ ok: true });
          socket
            .to([roomId, lobbyOf(roomId)])
            .emit(SERVER_EVENTS.roomClosed, { reason: 'owner-left', kept: outcome === 'ended' });
          io.in([roomId, lobbyOf(roomId)]).disconnectSockets(true);
          log.info({ roomId }, 'owner closed the room');
          return;
        }

        flushCodeEdits(roomId, participantId);

        const updated = await removeGuest(roomId, participantId);

        ack({ ok: true });
        logEvent(roomId, 'participant.left', `${myName} left the room`, myName);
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

        const targetName = room.participants.find((p) => p.participantId === targetId)?.name;

        flushCodeEdits(roomId, targetId);

        const updated = await removeGuest(roomId, targetId);

        ack({ ok: true });
        logEvent(roomId, 'participant.kicked', `${myName} removed ${targetName ?? 'the guest'}`, myName);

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

      /* Synchronous, before any await, so a reconnect racing this one is seen. */
      const sockets = liveSockets.get(key);

      sockets?.delete(socket.id);
      if (sockets && sockets.size === 0) liveSockets.delete(key);

      try {
        /* Another tab of theirs is still here, so they haven't really gone. */
        if (isLive(roomId, participantId)) return;

        flushCodeEdits(roomId, participantId);
        /* The next "started camera" after they come back is a real event. */
        lastMedia.delete(key);

        const result = await syncPresence(roomId, participantId);

        /* Only announce it if they're still gone once the save landed. */
        if (result.status === 'ok' && !isLive(roomId, participantId)) {
          socket.to(roomId).emit(SERVER_EVENTS.participantLeft, {
            room: toPublicRoom(result.room),
            participantId,
          });
          schedulePresenceCheck(io, roomId, participantId);

          const stillMember = result.room.participants.some((p) => p.participantId === participantId);

          if (stillMember) {
            loggedOffline.add(key);
            logEvent(roomId, 'participant.offline', `${myName} went offline`, myName);
          }
        }
      } catch (err) {
        log.error({ err, roomId, participantId }, 'disconnect cleanup failed');
      }
    }
  });

  setIo(io);

  return io;
}
