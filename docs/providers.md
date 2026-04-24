# Providers

The provider layer adapts an upstream API to the service's domain types. Everything a provider produces is a normalized `Candle` — consumers (jobs, repositories, scanner) are provider-agnostic.

## The `Provider` interface

```ts
// src/providers/provider.ts
export interface Provider {
  readonly name: string;

  fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle>;
  getEarliestAvailableTimestamp(symbol: string, timeframe: Timeframe): Promise<Date>;
  streamLiveCandles(params: StreamLiveCandlesParams): AsyncIterable<Candle>;
}
```

### `fetchCandles`

Returns an **async iterable** rather than a resolved array. This is the right abstraction for both REST styles we have:

- Yahoo returns everything in one response; the Yahoo implementation yields once per response, possibly across multiple chunks if Yahoo's per-interval window is smaller than the requested range.
- Alpaca paginates via `next_page_token`; the Alpaca implementation yields across pages until the token is null.

Callers just write `for await (const c of provider.fetchCandles(params))` and don't care about either quirk.

### `getEarliestAvailableTimestamp`

Bounds the backfill. Different providers have different answers for the same (symbol, timeframe):

- **Yahoo intraday** — a rolling window (7 days for 1m, 60 days for 5m–30m, 730 days for 1h). Computed as `now - window`.
- **Yahoo daily and above** — back to IPO / listing date. Queried via a `chart(period1=1970-01-01)` call; the first returned candle's date is the answer.
- **Alpaca** — IEX feed goes back to 2016-01-01. Hardcoded for the free tier.

### `streamLiveCandles`

Reserved for WebSocket implementations. Currently throws `ProviderNotImplementedError` for both providers; the current live flow uses `LiveIngestJob.pollOnce()` built on `fetchCandles`. When we wire Alpaca's WebSocket feed this method will become the primary path for Alpaca; Yahoo will stay polling-only.

## Normalization invariants

Every mapping function produces a `Candle` that satisfies five invariants, regardless of upstream quirks. The invariants are documented at the top of each `mapping.ts`:

1. `openTime` and `closeTime` are UTC `Date` objects.
2. OHLCV fields are decimal **strings** — `.toFixed(8)` for prices, `String(v)` for volume — so `NUMERIC` columns never lose precision to binary floats.
3. `closeTime === openTime + timeframe.milliseconds - 1`.
4. `timeframe` is the canonical code (e.g. `'1m'`), never the provider-native form (`'1Min'`, `'1wk'`, etc.).
5. `providerId` is set from the caller's `MappingContext`.

These invariants are what allow candles from Yahoo, Alpaca, and any future provider to share the same `CandleRepository`, schema, and gap-detection logic. A `test/unit/alpaca-mapping.test.ts` case explicitly asserts structural equality of shape and types with Yahoo's output for the same inputs.

## Yahoo

- **Library:** [`yahoo-finance2`](https://www.npmjs.com/package/yahoo-finance2) v3+. Handles Yahoo's cookie / crumb auth dance.
- **Auth:** none.
- **Gotcha:** the default export is the **class**, not an instance. You must `new YahooFinance()`. Class methods are deprecated `never` stubs that TypeScript won't let you call productively.
- **History depth:**
  - `1m` → ~7 days rolling
  - `2m`–`30m` → ~60 days rolling
  - `1h` → ~730 days rolling
  - `1d` and above → IPO to today
- **Chunking:** the Yahoo provider chunks its own requests (`7 days` for 1m, `60 days` for other intraday, `700 days` for 1h, `5 years` for daily+). Silent truncation by Yahoo on over-large requests becomes a non-issue.
- **Unofficial.** Not an official Yahoo product; endpoints have changed before. Fine for a portfolio / personal project; not something I'd ship in a regulated production context.

## Alpaca

- **Transport:** direct REST via native `fetch`, no SDK. Endpoint is `/v2/stocks/{symbol}/bars`.
- **Auth:** `APCA-API-KEY-ID` and `APCA-API-SECRET-KEY` headers. Credentials live in config; never logged.
- **History depth:** IEX feed starts 2016-01-01 on the free tier.
- **Pagination:** `next_page_token` is forwarded as `?page_token=...` until the response returns `null`.
- **Rate limits:** 200 req/min for market data on the free tier. Not yet enforced client-side; the retry logic would back off on 429.
- **Feeds:**
  - `iex` (default) — single-exchange IEX data, free. Fine for demos and most portfolio-level analysis.
  - `sip` — full SIP data, paid subscription. Same code path; just set `ALPACA_FEED=sip`.

## Adding a new provider

A mechanical checklist:

1. **Adapter files.** Create `src/providers/<name>/` with at minimum `timeframes.ts`, `mapping.ts`, and `<name>-provider.ts`. If the provider needs HTTP auth or pagination, add `<name>-rest-client.ts`.
2. **Canonical timeframe translation.** Write `to<Name>Timeframe(tf)` that converts our canonical codes (`1m`, `5m`, `1h`, `1d`, `1w`, …) to the provider's format, and throws `UnsupportedTimeframeError` for codes the provider doesn't serve.
3. **Mapping.** Convert the provider's response shape to `Candle`, satisfying the five normalization invariants.
4. **Registry.** Add a case to `createProvider()` in [`src/providers/registry.ts`](../src/providers/registry.ts). Add the new name to the `ProviderName` union in [`src/config/index.ts`](../src/config/index.ts). Add any required credentials as optional env vars plus a zod refine that requires them when `PROVIDER=<name>`.
5. **Seed migration.** Add `migrations/000N_seed_<name>.sql` with an `INSERT INTO providers (name) VALUES ('<name>') ON CONFLICT DO NOTHING`.
6. **Tests.** Unit tests for timeframe translation and mapping (at minimum). An integration test against the real upstream is nice-to-have; a fetch-mocked client test is the portable equivalent when the upstream requires auth or rate limits harshly.
