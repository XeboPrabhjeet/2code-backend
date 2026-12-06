import mongoose from 'mongoose';

import { childLogger } from '../utils/logger';
import { env } from './env';

const log = childLogger('mongo');

export async function connectDb(): Promise<void> {
  mongoose.set('strictQuery', true);

  await mongoose.connect(env.mongoUri, {
    serverSelectionTimeoutMS: 5_000,
  });

  log.info({ db: mongoose.connection.name }, 'connected');

  /* Imported lazily so models register after the connection settings above. */
  const { migrateRoomIndexes } = await import('../models/room.model');

  await migrateRoomIndexes().catch((err: unknown) => log.error({ err }, 'room index migration failed'));

  mongoose.connection.on('error', (err) => {
    log.error({ err }, 'connection error');
  });

  mongoose.connection.on('disconnected', () => {
    log.warn('disconnected');
  });
}

export async function disconnectDb(): Promise<void> {
  await mongoose.connection.close();
}
