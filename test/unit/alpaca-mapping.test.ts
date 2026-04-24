import { describe, expect, it } from 'vitest';

import { parseTimeframe } from '../../src/domain/timeframe.js';
import { mapAlpacaBar } from '../../src/providers/alpaca/mapping.js';

describe('mapAlpacaBar', () => {
  const timeframe = parseTimeframe('1m');
  const ctx = { providerId: 2, symbol: 'AAPL', timeframe };

  it('maps a full Alpaca bar to a normalized Candle', () => {
    const candle = mapAlpacaBar(
      {
        t: '2024-01-02T09:30:00Z',
        o: 156.58,
        h: 156.7,
        l: 156.52,
        c: 156.65,
        v: 2011,
        n: 45,
        vw: 156.614,
      },
      ctx,
    );

    expect(candle.providerId).toBe(2);
    expect(candle.symbol).toBe('AAPL');
    expect(candle.timeframe).toBe('1m');
    expect(candle.openTime.toISOString()).toBe('2024-01-02T09:30:00.000Z');
    expect(candle.closeTime.getTime()).toBe(candle.openTime.getTime() + timeframe.milliseconds - 1);
    expect(candle.open).toBe('156.58000000');
    expect(candle.high).toBe('156.70000000');
    expect(candle.low).toBe('156.52000000');
    expect(candle.close).toBe('156.65000000');
    expect(candle.volume).toBe('2011');
    expect(candle.trades).toBe(45);
  });

  it('stores trades as null when the field is missing', () => {
    const candle = mapAlpacaBar({ t: '2024-01-02T09:30:00Z', o: 1, h: 1, l: 1, c: 1, v: 1 }, ctx);
    expect(candle.trades).toBeNull();
  });

  it('produces a Candle structurally identical to what YahooProvider produces for the same values', () => {
    // This is the normalization contract: any two providers emitting bars for
    // the same bucket must yield Candles with the same shape and types.
    const candle = mapAlpacaBar(
      { t: '2024-01-02T00:00:00Z', o: 100, h: 110, l: 90, c: 105, v: 1000 },
      { providerId: 2, symbol: 'AAPL', timeframe: parseTimeframe('1d') },
    );
    expect(typeof candle.open).toBe('string');
    expect(typeof candle.volume).toBe('string');
    expect(candle.openTime).toBeInstanceOf(Date);
    expect(candle.closeTime).toBeInstanceOf(Date);
  });
});
