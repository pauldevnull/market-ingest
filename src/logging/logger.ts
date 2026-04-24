import pino from 'pino';
import type { Logger, LoggerOptions as PinoLoggerOptions } from 'pino';

import type { LogLevel, NodeEnv } from '../config/index.js';

export type { Logger } from 'pino';

// The logger only needs to know the environment + level. Accepting a narrow
// structural type keeps tests terse and decouples logging from the full Config
// shape, which grows as we add providers and orchestration.
export interface LoggerOptions {
  readonly nodeEnv: NodeEnv;
  readonly logLevel: LogLevel;
}

function createPinoOptions(options: LoggerOptions): PinoLoggerOptions {
  const base: PinoLoggerOptions = {
    level: options.logLevel,
    base: { service: 'market-ingest' },
  };

  if (options.nodeEnv === 'production') {
    return base;
  }

  return {
    ...base,
    transport: {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:HH:MM:ss.l',
        ignore: 'pid,hostname',
      },
    },
  };
}

export function createLogger(options: LoggerOptions): Logger {
  return pino(createPinoOptions(options));
}
