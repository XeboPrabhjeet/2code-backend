import type { Request, Response } from 'express';
import { z } from 'zod';

import {
  getSessionDetail,
  listSessions,
  rejoinSession,
  setSaved,
} from '../services/sessions.service';
import { badRequest } from '../utils/httpError';

export async function getSessions(req: Request, res: Response): Promise<void> {
  res.status(200).json({ sessions: await listSessions(req.userId!) });
}

export async function getSession(req: Request, res: Response): Promise<void> {
  res.status(200).json(await getSessionDetail(req.params.roomId, req.userId!));
}

export async function postRejoin(req: Request, res: Response): Promise<void> {
  res.status(200).json(await rejoinSession(req.params.roomId, req.userId!));
}

const saveSchema = z.object({ saved: z.boolean() });

export async function postSave(req: Request, res: Response): Promise<void> {
  const parsed = saveSchema.safeParse(req.body);

  if (!parsed.success) throw badRequest('Say whether to save or unsave');

  res.status(200).json({ session: await setSaved(req.params.roomId, req.userId!, parsed.data.saved) });
}
