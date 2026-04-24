import { describe, expect, it } from 'vitest';

import type { Candle } from '../../src/domain/candle.js';
import { parseTimeframe } from '../../src/domain/timeframe.js';
import { createLogger } from '../../src/logging/logger.js';
import { YahooProvider } from '../../src/providers/yahoo/yahoo-provider.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });

const DAY_MS = 86_400_000;

describe('YahooProvider (hits real Yahoo endpoints)', () => {
  const provider = new YahooProvider(1, logger);

  it('fetches recent daily candles for AAPL in ascending open_time order', async () => {
    const tf = parseTimeframe('1d');
    const now = new Date();
    const start = new Date(now.getTime() - 30 * DAY_MS);

    const candles: Candle[] = [];
    for await (const candle of provider.fetchCandles({
      symbol: 'AAPL',
      timeframe: tf,
      startTime: start,
      endTime: now,
    })) {
      candles.push(candle);
    }

    expect(candles.length).toBeGreaterThan(0);
    const first = candles[0];
    expect(first?.symbol).toBe('AAPL');
    expect(first?.timeframe).toBe('1d');
    expect(first?.providerId).toBe(1);

    for (let i = 1; i < candles.length; i += 1) {
      const prev = candles[i - 1];
      const curr = candles[i];
      expect(curr && prev && curr.openTime.getTime() > prev.openTime.getTime()).toBe(true);
    }
  }, 30_000);

  it('returns an earliest-available timestamp for AAPL 1d that predates its IPO era', async () => {
    const tf = parseTimeframe('1d');
    const earliest = await provider.getEarliestAvailableTimestamp('AAPL', tf);
    // AAPL IPO was 1980-12-12; Yahoo's daily history goes back at least that far.
    expect(earliest.getTime()).toBeLessThan(new Date('1985-01-01').getTime());
  }, 30_000);

  it('returns a reasonable intraday earliest-available for 1m timeframe', async () => {
    const tf = parseTimeframe('1m');
    const earliest = await provider.getEarliestAvailableTimestamp('AAPL', tf);
    const now = Date.now();
    // Yahoo serves ~7 days of 1m history; allow a wide window here to avoid flake.
    expect(now - earliest.getTime()).toBeGreaterThan(1 * DAY_MS);
    expect(now - earliest.getTime()).toBeLessThan(30 * DAY_MS);
  });
});
