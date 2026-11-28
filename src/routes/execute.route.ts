import { Router } from 'express';

import { postExecute } from '../controllers/execute.controller';
import { requireRoomAuth } from '../middleware/requireRoomAuth';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.post('/', requireRoomAuth, asyncHandler(postExecute));

export default router;
