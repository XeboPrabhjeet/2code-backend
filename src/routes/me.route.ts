import { Router } from 'express';

import { getSession, getSessions, postRejoin, postSave } from '../controllers/me.controller';
import { requireAccount } from '../middleware/requireAccount';
import { asyncHandler } from '../utils/asyncHandler';

/* Everything about the signed-in user's own sessions. */
const router = Router();

router.use(requireAccount);

router.get('/sessions', asyncHandler(getSessions));
router.get('/sessions/:roomId', asyncHandler(getSession));
router.post('/sessions/:roomId/rejoin', asyncHandler(postRejoin));
router.post('/sessions/:roomId/save', asyncHandler(postSave));

export default router;
