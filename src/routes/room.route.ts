import { Router } from 'express';

import {
  getRoomState,
  getRoomSummary,
  postJoinRoom,
  postRoom,
} from '../controllers/room.controller';
import { optionalAccount } from '../middleware/requireAccount';
import { requireMatchingRoom, requireRoomAuth } from '../middleware/requireRoomAuth';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

/* Signed-in users get rooms that are kept as sessions; guests get throwaway rooms. */
router.post('/', optionalAccount, asyncHandler(postRoom));
router.get('/:roomId', asyncHandler(getRoomSummary));
router.post('/:roomId/join', optionalAccount, asyncHandler(postJoinRoom));

router.get(
  '/:roomId/state',
  requireRoomAuth,
  requireMatchingRoom,
  asyncHandler(getRoomState),
);

export default router;
