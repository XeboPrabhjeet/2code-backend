import type { Server } from 'socket.io';

let ioRef: Server | null = null;

export function setIo(server: Server): void {
  ioRef = server;
}

/* Lets REST controllers (e.g. /execute) push results to a room. */
export function emitToRoom(roomId: string, event: string, payload: unknown): void {
  ioRef?.to(roomId).emit(event, payload);
}
