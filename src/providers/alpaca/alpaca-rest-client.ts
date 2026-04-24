import type { AlpacaFeed } from '../../config/index.js';

import type { AlpacaBarLike } from './mapping.js';
import type { AlpacaTimeframe } from './timeframes.js';

const DEFAULT_DATA_URL = 'https://data.alpaca.markets';

type FetchFn = (input: URL | string, init?: RequestInit) => Promise<Response>;

export interface AlpacaRestClientOptions {
  readonly keyId: string;
  readonly secretKey: string;
  readonly dataUrl?: string;
  readonly feed: AlpacaFeed;
  readonly fetch?: FetchFn; // injected for tests
}

export interface AlpacaBarsParams {
  readonly symbol: string;
  readonly timeframe: AlpacaTimeframe;
  readonly start: Date;
  readonly end?: Date;
  readonly limit?: number;
  readonly pageToken?: string;
}

export interface AlpacaBarsPage {
  readonly bars: readonly AlpacaBarLike[];
  readonly nextPageToken: string | null;
}

interface AlpacaBarsResponseBody {
  bars?: AlpacaBarLike[];
  next_page_token?: string | null;
}

export class AlpacaRestClient {
  private readonly fetchFn: FetchFn;
  private readonly baseUrl: string;

  constructor(private readonly options: AlpacaRestClientOptions) {
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.baseUrl = options.dataUrl ?? DEFAULT_DATA_URL;
  }

  async fetchBars(params: AlpacaBarsParams): Promise<AlpacaBarsPage> {
    const url = new URL(`/v2/stocks/${encodeURIComponent(params.symbol)}/bars`, this.baseUrl);
    url.searchParams.set('start', params.start.toISOString());
    if (params.end) {
      url.searchParams.set('end', params.end.toISOString());
    }
    url.searchParams.set('timeframe', params.timeframe);
    url.searchParams.set('limit', String(params.limit ?? 1000));
    url.searchParams.set('adjustment', 'raw');
    url.searchParams.set('feed', this.options.feed);
    if (params.pageToken) {
      url.searchParams.set('page_token', params.pageToken);
    }

    const response = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        'APCA-API-KEY-ID': this.options.keyId,
        'APCA-API-SECRET-KEY': this.options.secretKey,
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Alpaca ${response.status.toString()} ${response.statusText}: ${body}`);
    }

    const json = (await response.json()) as AlpacaBarsResponseBody;
    return {
      bars: json.bars ?? [],
      nextPageToken: json.next_page_token ?? null,
    };
  }
}
