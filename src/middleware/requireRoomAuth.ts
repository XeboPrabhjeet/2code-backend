import type { NextFunction, Request, Response } from 'express';

import { unauthorized } from '../utils/httpError';
import { verifyRoomToken } from '../utils/token';

/* Every room action is authorised by the token handed out at create/join time. */
export function requireRoomAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');

  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    next(unauthorized('Missing bearer token'));
    return;
  }

  const payload = verifyRoomToken(token);

  if (!payload) {
    next(unauthorized('Invalid or expired token'));
    return;
  }

  req.auth = payload;
  next();
}

/* Guards routes carrying a :roomId so a token for room A can't act on room B. */
export function requireMatchingRoom(req: Request, _res: Response, next: NextFunction): void {
  const roomId = req.params.roomId?.toUpperCase();

  if (!req.auth || req.auth.roomId !== roomId) {
    next(unauthorized('Token does not grant access to this room'));
    return;
  }

  next();
}
