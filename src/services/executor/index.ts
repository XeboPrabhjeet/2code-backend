import { env } from '../../config/env';
import { dockerExecutor } from './docker.executor';
import { jdoodleExecutor } from './jdoodle.executor';
import { judge0Executor } from './judge0.executor';
import type { Executor } from './types';

const drivers: Record<typeof env.executor.driver, Executor> = {
  docker: dockerExecutor,
  judge0: judge0Executor,
  jdoodle: jdoodleExecutor,
};

/* Unknown values fall back to Docker, same as before. */
export const executor: Executor = drivers[env.executor.driver] ?? dockerExecutor;

export * from './types';
