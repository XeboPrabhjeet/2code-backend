import { Router } from 'express';

import {
  getRoomState,
  getRoomSummary,
  postJoinRoom,
  postRoom,
} from '../controllers/room.controller';
import { requireMatchingRoom, requireRoomAuth } from '../middleware/requireRoomAuth';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.post('/', asyncHandler(postRoom));
router.get('/:roomId', asyncHandler(getRoomSummary));
router.post('/:roomId/join', asyncHandler(postJoinRoom));

router.get(
  '/:roomId/state',
  requireRoomAuth,
  requireMatchingRoom,
  asyncHandler(getRoomState),
);

export default router;
