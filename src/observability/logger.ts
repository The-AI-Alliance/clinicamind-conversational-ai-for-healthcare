import pino from 'pino';

const logLevel = process.env['LOG_LEVEL'] ?? 'info';
const isDevelopment = process.env['NODE_ENV'] !== 'production';

export const logger = pino({
  level: logLevel,
  transport: isDevelopment
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
  formatters: {
    level: (label) => ({ level: label }),
  },
  base: {
    service: 'conversational-infra',
    version: process.env['npm_package_version'] ?? '0.0.0',
  },
});

export function createChildLogger(bindings: Record<string, unknown>): pino.Logger {
  return logger.child(bindings);
}

export type Logger = pino.Logger;
