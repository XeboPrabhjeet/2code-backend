import type { NextFunction, Request, RequestHandler, Response } from 'express';

/* Express 4 does not forward rejected promises to the error handler on its own. */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
