import type { Timeframe } from '../../domain/timeframe.js';
import { UnsupportedTimeframeError } from '../provider.js';

// Mirrors yahoo-finance2's ChartOptions['interval'] union. Declared locally so
// we don't deep-import library internals; if Yahoo adds an interval we care
// about, we extend this union.
export type YahooInterval =
  | '1m'
  | '2m'
  | '5m'
  | '15m'
  | '30m'
  | '60m'
  | '90m'
  | '1h'
  | '1d'
  | '5d'
  | '1wk'
  | '1mo'
  | '3mo';

const CANONICAL_TO_YAHOO: Record<string, YahooInterval> = {
  '1m': '1m',
  '2m': '2m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '1d': '1d',
  '5d': '5d',
  '1w': '1wk',
};

export function toYahooInterval(tf: Timeframe): YahooInterval {
  const mapped = CANONICAL_TO_YAHOO[tf.code];
  if (!mapped) {
    throw new UnsupportedTimeframeError('yahoo', tf.code);
  }
  return mapped;
}

export const YAHOO_SUPPORTED_TIMEFRAMES: readonly string[] = Object.freeze(
  Object.keys(CANONICAL_TO_YAHOO),
);
