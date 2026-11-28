import type { RoomTokenPayload } from '../utils/token';

declare global {
  namespace Express {
    interface Request {
      auth?: RoomTokenPayload;
    }
  }
}

export {};
