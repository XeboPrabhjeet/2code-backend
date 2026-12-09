import dotenv from 'dotenv';

dotenv.config();

const isProduction = process.env.NODE_ENV === 'production';

function requiredInProduction(name: string, fallback: string): string {
  const value = process.env[name];

  if (value) return value;

  if (isProduction) {
    throw new Error(`[backend] ${name} must be set when NODE_ENV=production`);
  }

  return fallback;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 5001),
  /* trace | debug | info | warn | error | fatal | silent */
  logLevel: process.env.LOG_LEVEL ?? (isProduction ? 'info' : 'debug'),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',

  mongoUri: process.env.MONGO_URI ?? 'mongodb://127.0.0.1:27017/2code',

  jwtSecret: requiredInProduction('JWT_SECRET', 'dev-only-insecure-secret'),
  /* A room token outlives a long pairing session but not forever. */
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '12h',
  /* Sign-in (account) tokens last much longer than room tokens. */
  accountTokenExpiresIn: process.env.ACCOUNT_TOKEN_EXPIRES_IN ?? '30d',
  /* OAuth client ID from Google Cloud Console; Google sign-in is off without it. */
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  /* An ended session nobody saved is deleted after this many days. */
  endedSessionRetentionDays: Number(process.env.ENDED_SESSION_RETENTION_DAYS ?? 30),

  /* Idle rooms are reaped by a Mongo TTL index on `lastActiveAt`. */
  roomTtlSeconds: Number(process.env.ROOM_TTL_SECONDS ?? 60 * 60 * 24),
  roomCapacity: 2,
  /* How long someone may be offline before a guest's seat is freed, or an
     owner's edit access passes to the guest. */
  presenceGraceMs: Number(process.env.PRESENCE_GRACE_MS ?? 2 * 60_000),

  executor: {
    /* 'docker' runs locally with zero setup; 'judge0' (self-hosted or RapidAPI)
       and 'jdoodle' (hosted API) are the deployment paths. */
    driver: (process.env.EXECUTOR_DRIVER ?? 'docker') as 'docker' | 'judge0' | 'jdoodle',
    timeoutMs: Number(process.env.EXECUTOR_TIMEOUT_MS ?? 10_000),
    memoryMb: Number(process.env.EXECUTOR_MEMORY_MB ?? 256),
    maxOutputBytes: Number(process.env.EXECUTOR_MAX_OUTPUT_BYTES ?? 64 * 1024),
    maxSourceBytes: Number(process.env.EXECUTOR_MAX_SOURCE_BYTES ?? 128 * 1024),

    dockerImage: process.env.EXECUTOR_DOCKER_IMAGE ?? 'gcc:13',

    judge0Url: process.env.JUDGE0_URL ?? 'http://localhost:2358',
    judge0Key: process.env.JUDGE0_KEY ?? '',
    judge0LanguageId: Number(
      process.env.JUDGE0_LANGUAGE_ID ?? 54,
    ),

    /* From https://www.jdoodle.com/subscribe-api — keep the secret server-side. */
    jdoodleClientId: process.env.JDOODLE_CLIENT_ID ?? '',
    jdoodleClientSecret: process.env.JDOODLE_CLIENT_SECRET ?? '',
    /* JDoodle's language code and compiler version index (see their language list). */
    jdoodleLanguage: process.env.JDOODLE_LANGUAGE ?? 'cpp17',
    jdoodleVersionIndex: process.env.JDOODLE_VERSION_INDEX ?? '0',
  },
} as const;

export const isDev = env.nodeEnv !== 'production';
