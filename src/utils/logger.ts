import pino from 'pino';
import { pinoHttp } from 'pino-http';

import { env, isDev } from '../config/env';

/* JSON lines in production (ship to any log collector); pretty, colored output in dev. */
export const logger = pino({
  level: env.logLevel,
  base: { service: 'backend' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'token',
      'password',
      '*.token',
      '*.password',
    ],
    censor: '[redacted]',
  },
  ...(isDev && {
    transport: {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l', ignore: 'pid,hostname,service' },
    },
  }),
});

/* One log line per HTTP request, with status-based level. */
export const httpLogger = pinoHttp({
  logger,
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  /* Health checks would drown out everything else. */
  autoLogging: { ignore: (req) => req.url?.startsWith('/api/health') ?? false },
  serializers: {
    req: (req) => ({ method: req.method, url: req.url }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

/* Scoped logger, e.g. `childLogger('socket')`, so lines can be filtered by module. */
export function childLogger(module: string) {
  return logger.child({ module });
}
