import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AlpacaRestClient } from '../../src/providers/alpaca/alpaca-rest-client.js';

function mockResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

describe('AlpacaRestClient', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
  });

  function makeClient(): AlpacaRestClient {
    return new AlpacaRestClient({
      keyId: 'test-key',
      secretKey: 'test-secret',
      feed: 'iex',
      fetch: fetchMock,
    });
  }

  it('builds the correct URL, query string, and auth headers', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ bars: [], next_page_token: null }));
    const client = makeClient();

    await client.fetchBars({
      symbol: 'AAPL',
      timeframe: '1Day',
      start: new Date('2024-01-01T00:00:00Z'),
      end: new Date('2024-02-01T00:00:00Z'),
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [urlArg, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(urlArg.pathname).toBe('/v2/stocks/AAPL/bars');
    expect(urlArg.searchParams.get('start')).toBe('2024-01-01T00:00:00.000Z');
    expect(urlArg.searchParams.get('end')).toBe('2024-02-01T00:00:00.000Z');
    expect(urlArg.searchParams.get('timeframe')).toBe('1Day');
    expect(urlArg.searchParams.get('feed')).toBe('iex');
    expect(urlArg.searchParams.get('adjustment')).toBe('raw');
    expect(urlArg.searchParams.get('limit')).toBe('1000');

    const headers = init.headers as Record<string, string>;
    expect(headers['APCA-API-KEY-ID']).toBe('test-key');
    expect(headers['APCA-API-SECRET-KEY']).toBe('test-secret');
  });

  it('forwards pageToken as page_token query param', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ bars: [], next_page_token: null }));
    const client = makeClient();

    await client.fetchBars({
      symbol: 'AAPL',
      timeframe: '1Day',
      start: new Date('2024-01-01T00:00:00Z'),
      pageToken: 'cursor-abc',
    });

    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(url.searchParams.get('page_token')).toBe('cursor-abc');
  });

  it('returns bars and nextPageToken parsed from the response', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        bars: [{ t: '2024-01-02T00:00:00Z', o: 1, h: 2, l: 0.5, c: 1.5, v: 100 }],
        next_page_token: 'next-token',
      }),
    );

    const page = await makeClient().fetchBars({
      symbol: 'AAPL',
      timeframe: '1Day',
      start: new Date('2024-01-01T00:00:00Z'),
    });

    expect(page.bars).toHaveLength(1);
    expect(page.nextPageToken).toBe('next-token');
  });

  it('throws with status code and body on non-ok response', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse('unauthorized', false, 401));
    await expect(
      makeClient().fetchBars({
        symbol: 'AAPL',
        timeframe: '1Day',
        start: new Date('2024-01-01T00:00:00Z'),
      }),
    ).rejects.toThrow(/401.*unauthorized/);
  });
});
