import { env } from '../../config/env';
import { dockerExecutor } from './docker.executor';
import { judge0Executor } from './judge0.executor';
import type { Executor } from './types';

export const executor: Executor =
  env.executor.driver === 'judge0' ? judge0Executor : dockerExecutor;

export * from './types';
