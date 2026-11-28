import { Router } from 'express';

import executeRouter from './execute.route';
import healthRouter from './health.route';
import roomRouter from './room.route';

const router = Router();

router.use('/health', healthRouter);
router.use('/rooms', roomRouter);
router.use('/execute', executeRouter);

export default router;
