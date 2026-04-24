import type { Candle } from '../domain/candle.js';
import type { Timeframe } from '../domain/timeframe.js';

export interface FetchCandlesParams {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly startTime: Date;
  readonly endTime?: Date;
}

export interface StreamLiveCandlesParams {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly signal?: AbortSignal;
}

/**
 * A Provider is a source of OHLCV candle data. Implementations adapt a specific
 * upstream (exchange, vendor, aggregator) to a uniform contract:
 *
 *  - `fetchCandles` yields closed candles in ascending open_time order across
 *    the requested range. Pagination is the implementation's concern.
 *  - `getEarliestAvailableTimestamp` bounds the backfill: how far back can this
 *    provider go for this (symbol, timeframe)?
 *  - `streamLiveCandles` yields newly-closed candles as they become available.
 *  - `supportsStreaming` indicates whether `streamLiveCandles` will succeed for
 *    a given timeframe. Consumers check this to decide between push-based
 *    streaming and REST polling.
 *  - `close` is an optional lifecycle hook for providers with long-lived
 *    resources such as WebSockets.
 */
export interface Provider {
  readonly name: string;
  fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle>;
  getEarliestAvailableTimestamp(symbol: string, timeframe: Timeframe): Promise<Date>;
  supportsStreaming(timeframe: Timeframe): boolean;
  streamLiveCandles(params: StreamLiveCandlesParams): AsyncIterable<Candle>;
  close?(): Promise<void>;
}

export class UnsupportedTimeframeError extends Error {
  constructor(providerName: string, timeframeCode: string) {
    super(`Provider "${providerName}" does not support timeframe "${timeframeCode}"`);
    this.name = 'UnsupportedTimeframeError';
  }
}

export class ProviderNotImplementedError extends Error {
  constructor(providerName: string, feature: string) {
    super(`Provider "${providerName}" has not implemented "${feature}" yet`);
    this.name = 'ProviderNotImplementedError';
  }
}
