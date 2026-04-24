import YahooFinance from 'yahoo-finance2';
import type { ChartOptionsWithReturnArray } from 'yahoo-finance2/modules/chart';

import type { Candle } from '../../domain/candle.js';
import type { Timeframe } from '../../domain/timeframe.js';
import type { Logger } from '../../logging/logger.js';
import {
  ProviderNotImplementedError,
  type FetchCandlesParams,
  type Provider,
  type StreamLiveCandlesParams,
} from '../provider.js';

import { mapYahooQuote } from './mapping.js';
import { toYahooInterval } from './timeframes.js';

const yahooFinance = new YahooFinance();

const DAY_MS = 86_400_000;

// Approximate per-timeframe history windows Yahoo will serve. Values are
// slightly conservative (real limits are 7/60/730 days) to avoid empty
// responses at the edge. Daily and above fall through to an API-driven lookup.
const INTRADAY_WINDOW_MS: Record<string, number> = {
  '1m': 7 * DAY_MS,
  '2m': 60 * DAY_MS,
  '5m': 60 * DAY_MS,
  '15m': 60 * DAY_MS,
  '30m': 60 * DAY_MS,
  '1h': 730 * DAY_MS,
};

/**
 * Per-request chunk size. Yahoo silently truncates requests exceeding its
 * per-interval limit (e.g. a 30-day range of 1m candles returns only the last
 * 7 days). To backfill longer ranges we split the query into chunks that each
 * fit inside the limit, then stitch the results.
 */
function chunkMsFor(tf: Timeframe): number {
  if (tf.code === '1m') return 7 * DAY_MS;
  if (tf.unit === 'm') return 60 * DAY_MS;
  if (tf.unit === 'h') return 700 * DAY_MS;
  return 365 * 5 * DAY_MS; // daily / weekly — large chunks are free
}

export class YahooProvider implements Provider {
  readonly name = 'yahoo';

  constructor(
    private readonly providerId: number,
    private readonly logger: Logger,
  ) {}

  async *fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle> {
    const interval = toYahooInterval(params.timeframe);
    const chunkMs = chunkMsFor(params.timeframe);
    const endMs = (params.endTime ?? new Date()).getTime();
    const ctx = {
      providerId: this.providerId,
      symbol: params.symbol,
      timeframe: params.timeframe,
    };

    let cursorMs = params.startTime.getTime();
    let chunks = 0;
    while (cursorMs < endMs) {
      const chunkEndMs = Math.min(cursorMs + chunkMs, endMs);
      const options: ChartOptionsWithReturnArray = {
        period1: new Date(cursorMs),
        period2: new Date(chunkEndMs),
        interval,
      };
      const result = await yahooFinance.chart(params.symbol, options);
      chunks += 1;
      this.logger.debug(
        {
          symbol: params.symbol,
          timeframe: params.timeframe.code,
          chunk: chunks,
          quotes: result.quotes.length,
        },
        'yahoo chart fetched',
      );
      for (const quote of result.quotes) {
        const candle = mapYahooQuote(quote, ctx);
        if (candle) yield candle;
      }
      cursorMs = chunkEndMs;
    }
  }

  async getEarliestAvailableTimestamp(symbol: string, timeframe: Timeframe): Promise<Date> {
    const intradayWindow = INTRADAY_WINDOW_MS[timeframe.code];
    if (intradayWindow !== undefined) {
      return new Date(Date.now() - intradayWindow);
    }
    const options: ChartOptionsWithReturnArray = {
      period1: new Date('1970-01-01'),
      period2: new Date(),
      interval: toYahooInterval(timeframe),
    };
    const result = await yahooFinance.chart(symbol, options);
    const first = result.quotes[0];
    if (!first) {
      throw new Error(
        `Yahoo returned no ${timeframe.code} candles for ${symbol}; cannot determine earliest timestamp`,
      );
    }
    return first.date;
  }

  supportsStreaming(_timeframe: Timeframe): boolean {
    // Yahoo has no WebSocket feed; live data is REST polling only.
    return false;
  }

  streamLiveCandles(_params: StreamLiveCandlesParams): AsyncIterable<Candle> {
    throw new ProviderNotImplementedError(this.name, 'streamLiveCandles');
  }
}
