# Roadmap

Prioritized by "what's the biggest leap in real usefulness per unit of work."

## Near-term

**WebSocket live streaming (Alpaca).** `Provider.streamLiveCandles` exists as a method on the interface for exactly this. Implementation is a thin wrapper over Alpaca's `wss://stream.data.alpaca.markets/v2/iex` with a `subscribe` message per symbol. Trade-offs worth capturing: reconnection / backoff, heartbeat handling, and how backpressure from the DB interacts with a push source (buffer + drop-oldest vs. apply pause).

**Market-calendar awareness for live polling.** During off-hours the service is doing work that will always return "no new candles". Integrate a small calendar (NYSE, NASDAQ, Binance-is-always-open, etc.) per provider so the live loop sleeps through market close. Fixes the cross-DST edge case in gap detection along the way.

**Retry with exponential backoff and jitter.** Currently live polling just retries on the next interval. A real retry helper in `src/util/retry.ts` with `Retry-After` header support would make rate-limit handling cleaner and let backfill survive more kinds of transient failure.

**Health endpoint.** Tiny `/healthz` and `/ready` HTTP server. Readiness fails while migrations haven't been applied; liveness flips false if the orchestrator exits. Makes the service deployable behind a load balancer without guesswork.

## Medium-term

**Query API.** Read-side HTTP endpoint — `GET /candles?symbol=AAPL&timeframe=1d&from=...&to=...`. Turns the stored data into something a dashboard can use. Keep it small: Express or Fastify, zod-validated query params, pagination, same logger.

**Prometheus metrics.** Candles ingested / sec, upsert latency P99, live poll success rate, known_gaps size per series. The structured logs already capture most of this; migrating to `prom-client` histograms is additive.

**Multi-provider per process.** The config today selects one `PROVIDER`. A small refactor lets a single process drive multiple providers concurrently (`Config.providers: ProviderName[]` and the orchestrator running phase 2/3 per-provider-per-series). Useful when you want Yahoo daily and Alpaca intraday in one deployment.

**Dockerfile for the app.** A multi-stage build: `npm ci && npm run build` in a builder stage, then a slim runtime stage that copies `dist/` and `migrations/`. Together with the existing `docker-compose.yml` this gives a one-command local stack.

## Longer-term

**Horizontal scaling.** Two instances against the same DB would race on `ingestion_state.last_live_tick_at`. Options: advisory locks keyed by `(provider_id, symbol, timeframe)`, or a coordinator that partitions symbols across workers. The upsert on `candles` is already safe; only the state row needs coordination.

**More providers.** Finnhub, Polygon, Tiingo, Coinbase — each one exercises a different corner of the `Provider` abstraction (auth styles, pagination shapes, symbol-normalization quirks). The adapter checklist in [providers.md](providers.md#adding-a-new-provider) scales linearly per provider.

**Backfill resume with partial-batch progress.** Today a backfill that dies mid-stream loses everything after the last successful batch flush. With `BACKFILL_BATCH_SIZE=1000` that's at most ~1000 candles; fine for MVP. A future version could persist a per-series cursor in `ingestion_state` mid-stream so resumes are tight.

**Materialized aggregations.** Pre-compute `5m`/`15m`/`1h` candles from `1m` in the database so consumers get consistent bars without running multiple ingestion series for the same asset. Needs idempotent recomputation on backfill.

## Not on the roadmap

Things I've considered and deliberately decided against:

- **ORM.** The SQL is the interesting part. Kysely would be nicer type-safety than raw queries, but for a codebase this size the explicit SQL communicates more.
- **Hand-rolled decimal library for OHLCV math.** We don't _do_ math on OHLCV values here; we store them and emit them. Strings round-trip through `pg`'s NUMERIC without any precision loss. If a consumer needs to add two candles' values they reach for their own `decimal.js` / `big.js`; that's out of scope.
- **Custom migration runner with DSL.** The SQL-file-plus-tiny-TS-runner approach in [`src/db/migrate.ts`](../src/db/migrate.ts) is 90 lines and does exactly what's needed. Adopting `node-pg-migrate` or `knex` would trade those 90 lines for a dependency and a DSL to learn.
