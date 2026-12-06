import { Router } from 'express';

import {
  getAuthConfig,
  getMe,
  postGoogle,
  postLogIn,
  postSignUp,
} from '../controllers/auth.controller';
import { requireAccount } from '../middleware/requireAccount';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.get('/config', getAuthConfig);
router.post('/signup', asyncHandler(postSignUp));
router.post('/login', asyncHandler(postLogIn));
router.post('/google', asyncHandler(postGoogle));
router.get('/me', requireAccount, asyncHandler(getMe));

export default router;
