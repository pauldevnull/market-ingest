import { describe, expect, it } from 'vitest';

import { parseTimeframe } from '../../src/domain/timeframe.js';
import { mapYahooQuote } from '../../src/providers/yahoo/mapping.js';

describe('mapYahooQuote', () => {
  const timeframe = parseTimeframe('1d');
  const ctx = { providerId: 7, symbol: 'AAPL', timeframe };
  const date = new Date('2024-01-02T00:00:00.000Z');

  it('maps a complete quote to a Candle with fixed-scale OHLC', () => {
    const candle = mapYahooQuote(
      { date, open: 186.12, high: 188.44, low: 185.8, close: 187.99, volume: 52345678 },
      ctx,
    );

    expect(candle).not.toBeNull();
    expect(candle?.providerId).toBe(7);
    expect(candle?.symbol).toBe('AAPL');
    expect(candle?.timeframe).toBe('1d');
    expect(candle?.openTime.toISOString()).toBe(date.toISOString());
    expect(candle?.closeTime.getTime()).toBe(date.getTime() + timeframe.milliseconds - 1);
    expect(candle?.open).toBe('186.12000000');
    expect(candle?.high).toBe('188.44000000');
    expect(candle?.low).toBe('185.80000000');
    expect(candle?.close).toBe('187.99000000');
    expect(candle?.volume).toBe('52345678');
    expect(candle?.trades).toBeNull();
  });

  it.each([
    { field: 'open', quote: { date, open: null, high: 1, low: 1, close: 1, volume: 1 } },
    { field: 'high', quote: { date, open: 1, high: null, low: 1, close: 1, volume: 1 } },
    { field: 'low', quote: { date, open: 1, high: 1, low: null, close: 1, volume: 1 } },
    { field: 'close', quote: { date, open: 1, high: 1, low: 1, close: null, volume: 1 } },
    { field: 'volume', quote: { date, open: 1, high: 1, low: 1, close: 1, volume: null } },
  ])('returns null when $field is missing', ({ quote }) => {
    expect(mapYahooQuote(quote, ctx)).toBeNull();
  });

  it('returns null when any field is NaN', () => {
    expect(
      mapYahooQuote({ date, open: NaN, high: 1, low: 1, close: 1, volume: 1 }, ctx),
    ).toBeNull();
  });

  it('preserves fractional volume (e.g. crypto on Yahoo)', () => {
    const candle = mapYahooQuote({ date, open: 1, high: 1, low: 1, close: 1, volume: 12.5 }, ctx);
    expect(candle?.volume).toBe('12.5');
  });
});
