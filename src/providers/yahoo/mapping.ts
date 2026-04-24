import type { Candle } from '../../domain/candle.js';
import type { Timeframe } from '../../domain/timeframe.js';

// Structural type for a Yahoo chart quote. Deliberately loose to stay decoupled
// from yahoo-finance2 internal types and to absorb the library's occasional
// nulls, undefineds, and NaNs in one place.
export interface YahooQuoteLike {
  readonly date: Date;
  readonly open?: number | null;
  readonly high?: number | null;
  readonly low?: number | null;
  readonly close?: number | null;
  readonly volume?: number | null;
}

export interface MappingContext {
  readonly providerId: number;
  readonly symbol: string;
  readonly timeframe: Timeframe;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function mapYahooQuote(quote: YahooQuoteLike, ctx: MappingContext): Candle | null {
  const { open, high, low, close, volume } = quote;
  if (
    !isFiniteNumber(open) ||
    !isFiniteNumber(high) ||
    !isFiniteNumber(low) ||
    !isFiniteNumber(close) ||
    !isFiniteNumber(volume)
  ) {
    return null;
  }

  const openTime = quote.date;
  const closeTime = new Date(openTime.getTime() + ctx.timeframe.milliseconds - 1);
  return {
    providerId: ctx.providerId,
    symbol: ctx.symbol,
    timeframe: ctx.timeframe.code,
    openTime,
    closeTime,
    open: open.toFixed(8),
    high: high.toFixed(8),
    low: low.toFixed(8),
    close: close.toFixed(8),
    volume: String(volume),
    trades: null,
  };
}
