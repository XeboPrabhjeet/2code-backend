import type { RoomTokenPayload } from '../utils/token';

declare global {
  namespace Express {
    interface Request {
      auth?: RoomTokenPayload;
      /* Signed-in account, set by requireAccount / optionalAccount. */
      userId?: string | null;
    }
  }
}

export {};
