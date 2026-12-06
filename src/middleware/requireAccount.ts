import type { NextFunction, Request, Response } from 'express';

import { unauthorized } from '../utils/httpError';
import { verifyAccountToken } from '../utils/token';

function bearer(req: Request): string | null {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');

  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/* Routes that only make sense when signed in (my sessions, saving, …). */
export function requireAccount(req: Request, _res: Response, next: NextFunction): void {
  const token = bearer(req);
  const userId = token ? verifyAccountToken(token) : null;

  if (!userId) {
    next(unauthorized('Please log in again'));
    return;
  }

  req.userId = userId;
  next();
}

/* Routes open to guests that also remember a signed-in user (create/join). */
export function optionalAccount(req: Request, _res: Response, next: NextFunction): void {
  const token = bearer(req);

  req.userId = token ? verifyAccountToken(token) : null;
  next();
}
