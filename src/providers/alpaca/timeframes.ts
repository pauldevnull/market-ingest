import type { Timeframe } from '../../domain/timeframe.js';
import { UnsupportedTimeframeError } from '../provider.js';

// Alpaca encodes timeframes as `<N><Unit>` with PascalCase units.
// It supports the canonical set we care about plus arbitrary multiples.
export type AlpacaTimeframe =
  | '1Min'
  | '3Min'
  | '5Min'
  | '15Min'
  | '30Min'
  | '1Hour'
  | '2Hour'
  | '4Hour'
  | '1Day'
  | '1Week';

const CANONICAL_TO_ALPACA: Record<string, AlpacaTimeframe> = {
  '1m': '1Min',
  '3m': '3Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  '1h': '1Hour',
  '2h': '2Hour',
  '4h': '4Hour',
  '1d': '1Day',
  '1w': '1Week',
};

export function toAlpacaTimeframe(tf: Timeframe): AlpacaTimeframe {
  const mapped = CANONICAL_TO_ALPACA[tf.code];
  if (!mapped) {
    throw new UnsupportedTimeframeError('alpaca', tf.code);
  }
  return mapped;
}

export const ALPACA_SUPPORTED_TIMEFRAMES: readonly string[] = Object.freeze(
  Object.keys(CANONICAL_TO_ALPACA),
);
