import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';

import { env } from '../config/env';
import {
  getRoomOrThrow,
  reclaimEdit,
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

    socket.join(roomId);
    log.debug({ roomId, participantId, role, socketId: socket.id }, 'connected');

    try {
      const room = await setConnected(roomId, participantId, true);

      if (!room) {
        socket.emit(SERVER_EVENTS.errorMessage, { message: 'Room no longer exists' });
        socket.disconnect(true);
        return;
      }

      socket.emit(SERVER_EVENTS.roomState, { room: toPublicRoom(room), you: participantId });
      socket.to(roomId).emit(SERVER_EVENTS.participantJoined, { room: toPublicRoom(room) });
    } catch (err) {
      fail(socket, err);
      return;
    }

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

    socket.on('disconnect', async (reason) => {
      log.debug({ roomId, participantId, reason }, 'disconnected');
      try {
        const room = await setConnected(roomId, participantId, false);

        if (room) {
          socket.to(roomId).emit(SERVER_EVENTS.participantLeft, {
            room: toPublicRoom(room),
            participantId,
          });
        }
      } catch (err) {
        log.error({ err, roomId, participantId }, 'disconnect cleanup failed');
      }
    });
  });

  setIo(io);

  return io;
}
