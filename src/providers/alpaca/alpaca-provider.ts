import type { Candle } from '../../domain/candle.js';
import type { Timeframe } from '../../domain/timeframe.js';
import type { Logger } from '../../logging/logger.js';
import {
  ProviderNotImplementedError,
  type FetchCandlesParams,
  type Provider,
  type StreamLiveCandlesParams,
} from '../provider.js';

import type { AlpacaRestClient } from './alpaca-rest-client.js';
import { mapAlpacaBar } from './mapping.js';
import { toAlpacaTimeframe } from './timeframes.js';

// Alpaca's free tier (IEX feed) exposes bars back to 2016-01-01. Paid SIP may
// go further, but we use the documented free-tier floor by default; consumers
// can override via a symbol-specific discovery call later if needed.
const ALPACA_IEX_EARLIEST = new Date('2016-01-01T00:00:00Z');

export class AlpacaProvider implements Provider {
  readonly name = 'alpaca';

  constructor(
    private readonly providerId: number,
    private readonly client: AlpacaRestClient,
    private readonly logger: Logger,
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

  streamLiveCandles(_params: StreamLiveCandlesParams): AsyncIterable<Candle> {
    throw new ProviderNotImplementedError(this.name, 'streamLiveCandles');
  }
}
