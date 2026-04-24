import type { Candle } from '../../domain/candle.js';
import type { Timeframe } from '../../domain/timeframe.js';

// Every Provider mapping function must produce a Candle that satisfies the
// same invariants, regardless of upstream quirks:
//
//   - openTime / closeTime are UTC `Date` objects.
//   - OHLCV are decimal strings (fixed scale 8 for prices, preserved for volume)
//     so the NUMERIC columns don't lose precision to binary floats.
//   - closeTime == openTime + timeframe.milliseconds - 1
//   - timeframe is the canonical code (e.g. '1m'), not the provider-native form.
//   - providerId is set from the caller's MappingContext.
//
// This normalization is what lets candles from Yahoo, Alpaca, and any future
// provider share the same CandleRepository, schema, and gap-detection logic.

export interface AlpacaBarLike {
  readonly t: string; // ISO 8601 timestamp for the bar's open time
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
  readonly v: number;
  readonly n?: number | null; // trade count
  readonly vw?: number | null; // volume-weighted average price
}

export interface MappingContext {
  readonly providerId: number;
  readonly symbol: string;
  readonly timeframe: Timeframe;
}

export function mapAlpacaBar(bar: AlpacaBarLike, ctx: MappingContext): Candle {
  const openTime = new Date(bar.t);
  const closeTime = new Date(openTime.getTime() + ctx.timeframe.milliseconds - 1);
  return {
    providerId: ctx.providerId,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe.code,
    openTime,
    closeTime,
    open: bar.o.toFixed(8),
    high: bar.h.toFixed(8),
    low: bar.l.toFixed(8),
    close: bar.c.toFixed(8),
    volume: String(bar.v),
    trades: typeof bar.n === 'number' ? bar.n : null,
  };
}
