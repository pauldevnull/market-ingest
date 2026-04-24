import { z } from 'zod';

import { parseTimeframe, type Timeframe } from '../domain/timeframe.js';

export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
export type ProviderName = 'yahoo' | 'alpaca';
export type AlpacaFeed = 'iex' | 'sip';

export interface AlpacaCredentials {
  readonly keyId: string;
  readonly secretKey: string;
  readonly dataUrl: string | undefined;
  readonly feed: AlpacaFeed;
}

export interface Config {
  readonly nodeEnv: NodeEnv;
  readonly logLevel: LogLevel;
  readonly databaseUrl: string;
  readonly provider: ProviderName;
  readonly alpaca: AlpacaCredentials | null;
  readonly symbols: readonly string[];
  readonly timeframes: readonly Timeframe[];
  readonly backfillBatchSize: number;
}

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    DATABASE_URL: z.url(),
    PROVIDER: z.enum(['yahoo', 'alpaca']).default('yahoo'),
    ALPACA_KEY_ID: z.string().min(1).optional(),
    ALPACA_SECRET_KEY: z.string().min(1).optional(),
    ALPACA_DATA_URL: z.url().optional(),
    ALPACA_FEED: z.enum(['iex', 'sip']).default('iex'),
    SYMBOLS: z.string().min(1),
    TIMEFRAMES: z.string().min(1),
    BACKFILL_BATCH_SIZE: z.coerce.number().int().positive().default(1000),
  })
  .refine((v) => v.PROVIDER !== 'alpaca' || !!v.ALPACA_KEY_ID, {
    message: 'ALPACA_KEY_ID is required when PROVIDER=alpaca',
    path: ['ALPACA_KEY_ID'],
  })
  .refine((v) => v.PROVIDER !== 'alpaca' || !!v.ALPACA_SECRET_KEY, {
    message: 'ALPACA_SECRET_KEY is required when PROVIDER=alpaca',
    path: ['ALPACA_SECRET_KEY'],
  });

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('\n');
}

function splitList(input: string): string[] {
  return input
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${formatIssues(parsed.error)}`);
  }
  const data = parsed.data;

  const symbols = splitList(data.SYMBOLS).map((s) => s.toUpperCase());
  if (symbols.length === 0) {
    throw new Error('SYMBOLS must contain at least one non-empty symbol');
  }

  const rawTimeframes = splitList(data.TIMEFRAMES);
  if (rawTimeframes.length === 0) {
    throw new Error('TIMEFRAMES must contain at least one timeframe');
  }
  const timeframes = rawTimeframes.map((code) => parseTimeframe(code));

  const alpaca: AlpacaCredentials | null =
    data.PROVIDER === 'alpaca'
      ? Object.freeze({
          keyId: data.ALPACA_KEY_ID!,
          secretKey: data.ALPACA_SECRET_KEY!,
          dataUrl: data.ALPACA_DATA_URL,
          feed: data.ALPACA_FEED,
        })
      : null;

  return Object.freeze({
    nodeEnv: data.NODE_ENV,
    logLevel: data.LOG_LEVEL,
    databaseUrl: data.DATABASE_URL,
    provider: data.PROVIDER,
    alpaca,
    symbols: Object.freeze(symbols),
    timeframes: Object.freeze(timeframes),
    backfillBatchSize: data.BACKFILL_BATCH_SIZE,
  });
}
