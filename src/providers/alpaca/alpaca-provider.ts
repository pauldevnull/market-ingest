import type { Candle } from '../../domain/candle.js';
import type { Timeframe } from '../../domain/timeframe.js';
import type { Logger } from '../../logging/logger.js';
import {
  UnsupportedTimeframeError,
  type FetchCandlesParams,
  type Provider,
  type StreamLiveCandlesParams,
} from '../provider.js';

import type { AlpacaRestClient } from './alpaca-rest-client.js';
import type { AlpacaWsClient } from './alpaca-ws-client.js';
import { mapAlpacaBar } from './mapping.js';
import { toAlpacaTimeframe } from './timeframes.js';

// Alpaca's free tier (IEX feed) exposes bars back to 2016-01-01. Paid SIP may
// go further, but we use the documented free-tier floor by default; consumers
// can override via a symbol-specific discovery call later if needed.
const ALPACA_IEX_EARLIEST = new Date('2016-01-01T00:00:00Z');

// Alpaca's real-time bars stream emits one-minute bars only. Higher timeframes
// (5m, 15m, 1h, 1d, ...) stay on REST polling.
const STREAMING_TIMEFRAME = '1m';

export interface AlpacaProviderOptions {
  readonly createWsClient?: () => AlpacaWsClient;
}

export class AlpacaProvider implements Provider {
  readonly name = 'alpaca';
  private wsClient: AlpacaWsClient | null = null;

  constructor(
    private readonly providerId: number,
    private readonly client: AlpacaRestClient,
    private readonly logger: Logger,
    private readonly options: AlpacaProviderOptions = {},
  ) {}

  async *fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle> {
    const timeframe = toAlpacaTimeframe(params.timeframe);
    const ctx = {
      providerId: this.providerId,
      symbol: params.symbol,
      timeframe: params.timeframe,
    };

    let pageToken: string | undefined;
    let pagesFetched = 0;
    do {
      const page = await this.client.fetchBars({
        symbol: params.symbol,
        timeframe,
        start: params.startTime,
        end: params.endTime,
        pageToken,
      });
      pagesFetched += 1;
      this.logger.debug(
        {
          symbol: params.symbol,
          timeframe: params.timeframe.code,
          bars: page.bars.length,
          page: pagesFetched,
        },
        'alpaca bars page fetched',
      );
      for (const bar of page.bars) {
        yield mapAlpacaBar(bar, ctx);
      }
      pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async getEarliestAvailableTimestamp(_symbol: string, _timeframe: Timeframe): Promise<Date> {
    return ALPACA_IEX_EARLIEST;
  }

  supportsStreaming(timeframe: Timeframe): boolean {
    return !!this.options.createWsClient && timeframe.code === STREAMING_TIMEFRAME;
  }

  async *streamLiveCandles(params: StreamLiveCandlesParams): AsyncIterable<Candle> {
    if (!this.supportsStreaming(params.timeframe)) {
      throw new UnsupportedTimeframeError(this.name, `${params.timeframe.code} (live streaming)`);
    }
    const client = this.getWsClient();
    const ctx = {
      providerId: this.providerId,
      symbol: params.symbol,
      timeframe: params.timeframe,
    };
    for await (const bar of client.subscribeBars(params.symbol, params.signal)) {
      yield mapAlpacaBar(bar, ctx);
    }
  }

  async close(): Promise<void> {
    if (!this.wsClient) return;
    const client = this.wsClient;
    this.wsClient = null;
    await client.close();
  }

  private getWsClient(): AlpacaWsClient {
    if (!this.options.createWsClient) {
      throw new Error('AlpacaProvider was constructed without a WebSocket client factory');
    }
    this.wsClient ??= this.options.createWsClient();
    return this.wsClient;
  }
}
