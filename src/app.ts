import cors from 'cors';
import express, { Application } from 'express';

import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import routes from './routes';
import { httpLogger } from './utils/logger';

export function createApp(): Application {
  const app = express();

  app.use(httpLogger);
  app.use(cors({ origin: env.corsOrigin }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.use('/api', routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
