import { Router } from 'express';

import authRouter from './auth.route';
import executeRouter from './execute.route';
import healthRouter from './health.route';
import meRouter from './me.route';
import roomRouter from './room.route';

const router = Router();

router.use('/health', healthRouter);
router.use('/rooms', roomRouter);
router.use('/execute', executeRouter);
router.use('/auth', authRouter);
router.use('/me', meRouter);

export default router;
