import { NextFunction, Request, Response } from 'express';

import { isDev } from '../config/env';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    message: `Route ${req.method} ${req.originalUrl} not found`,
  });
}

/* Express identifies an error handler by its 4-arg signature, so `next` must stay. */
export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const status = err instanceof HttpError ? err.status : 500;

  /* Expected 4xx flow (room full, no edit access) is noise in the log. */
  if (status >= 500) {
    logger.error({ err, method: req.method, url: req.originalUrl }, 'unhandled error');
  }

  res.status(status).json({
    message:
      status >= 500 && !isDev ? 'Internal server error' : err.message || 'Internal server error',
  });
}
