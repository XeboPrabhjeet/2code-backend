import { createServer } from 'node:http';

import { createApp } from './app';
import { connectDb, disconnectDb } from './config/db';
import { env } from './config/env';
import { createSocketServer } from './realtime/socket';
import { logger } from './utils/logger';

async function main(): Promise<void> {
  await connectDb();

  const app = createApp();
  /* REST and Socket.IO share one HTTP server, so one port and one CORS origin. */
  const httpServer = createServer(app);
  const io = createSocketServer(httpServer);

  httpServer.listen(env.port, () => {
    logger.info(
      { port: env.port, env: env.nodeEnv, executor: env.executor.driver },
      `listening on http://localhost:${env.port}`,
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');

    io.close();
    httpServer.close();
    await disconnectDb();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'unhandled promise rejection');
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});

main().catch((err: Error) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
