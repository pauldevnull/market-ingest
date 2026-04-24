# Architecture

`market-ingest` is a layered service: a thin composition root at the top, an orchestrator that sequences work per series, jobs that express the three ingestion phases, providers that adapt upstream APIs, and repositories that own SQL. The layers have one reason to change each, and the seams between them are the places a new provider or a new phase slots in.

## Layers

```
src/
├─ index.ts                   # composition root
├─ config/                    # zod-validated env loader; loadConfig() → frozen Config
├─ logging/                   # pino factory; narrow LoggerOptions
├─ db/                        # pg pool factory and migrations runner
├─ domain/                    # Candle, SeriesKey, Timeframe — pure types
├─ util/                      # abortableSleep, shutdown handlers
├─ providers/
│  ├─ provider.ts             # interface + shared errors
│  ├─ registry.ts             # name → Provider factory
│  ├─ yahoo/                  # Yahoo implementation
│  └─ alpaca/                 # Alpaca implementation
├─ repositories/
│  ├─ candle-repository.ts
│  ├─ ingestion-state-repository.ts
│  ├─ known-gap-repository.ts
│  └─ provider-repository.ts
└─ ingestion/
   ├─ orchestrator.ts         # sweeps (symbol × timeframe)
   ├─ gap-scanner.ts          # phase 1: fill holes in stored range
   ├─ backfill-job.ts         # phase 2: extend forward from latest
   └─ live-ingest-job.ts      # phase 3: poll for new closed candles
```

## Ingestion lifecycle

For each `(provider, symbol, timeframe)` the orchestrator runs three phases, in order. Phase 1 and 2 run sequentially per series; phase 3 runs concurrently across all series.

### Phase 1 — Gap scan

Queries `CandleRepository.findGaps(key, tf)`, which walks consecutive stored candles and emits any bucket missing between an adjacent pair (excluding buckets already recorded in `known_gaps`). This scaffold-based algorithm is resilient to DST shifts, market holidays, and other real-world calendar irregularities that break a naive `generate_series(MIN, MAX, step)` approach.

The scanner then fetches the bracketing range from the provider and writes only the candles that actually fill a gap. Buckets the provider can't serve after a successful response are recorded to `known_gaps`. Provider errors throw; the orchestrator catches, logs, and continues — **no `known_gaps` mutation happens on error**, so outages can't poison future scans.

### Phase 2 — Backfill

Resumes from `findLatestOpenTime + 1 bucket`, or falls back to `provider.getEarliestAvailableTimestamp(symbol, tf)` on a fresh series. If the stored `latest` is older than what the provider still serves (common for intraday timeframes with rolling windows), the cursor advances to the provider's earliest-available with a warning — an unfillable gap remains, but the service doesn't crash asking for data that doesn't exist.

`BackfillJob` streams candles via `for await (const c of provider.fetchCandles(...))`, buffers to `BACKFILL_BATCH_SIZE`, upserts each batch, updates `ingestion_state.earliest_open_time` / `latest_open_time`, and marks `backfill_complete` at the end.

### Phase 3 — Live ingestion

After phases 1 and 2 complete for all series, the orchestrator launches one `LiveIngestJob.run(signal)` per series and `await Promise.all`s them. Each job picks one of two modes at startup based on `provider.supportsStreaming(timeframe)`:

**Streaming mode** — push-based. Currently active for Alpaca `1m` only (Yahoo has no WebSocket feed; Alpaca's bars stream is minute-only). The job consumes `provider.streamLiveCandles(...)` and persists each bar as it arrives. A **heartbeat log** fires every 60 seconds of silence so off-hours idleness doesn't look like a hang; it auto-suppresses when bars are flowing. On any stream error the job logs and reconnects with exponential backoff (1s → 30s cap), calling `streamLiveCandles` again — that re-runs the WebSocket handshake naturally. The `AlpacaWsClient` itself multiplexes subscriptions across symbols through a single socket (Alpaca's one-connection-per-account limit).

**Polling mode** — the default for everything else. Poll interval is `max(15s, min(tf/3, 5min))` at construction time. On each tick the job determines the resume cursor (same logic as backfill, same window-drift handling), fetches recent candles, **filters out any candle whose `close_time >= now`** so unclosed buckets are never persisted, upserts the rest, and updates `ingestion_state`. Transient errors are logged and retried on the next tick.

Both modes exit promptly on an aborted signal.

## Error handling

- **Per-iteration containment.** Live polling catches errors at the poll boundary. Backfill lets errors propagate, but the orchestrator catches at the per-series boundary so one failing series doesn't stop the others.
- **No destructive actions on uncertain state.** The gap scanner only records `known_gaps` on a _response_ (which may legitimately be empty). A thrown exception leaves `known_gaps` untouched and retries next time.
- **Idempotent upserts everywhere.** `INSERT ... ON CONFLICT DO UPDATE` on candles, `ON CONFLICT DO NOTHING` on `known_gaps`, `ON CONFLICT DO UPDATE` with `LEAST`/`GREATEST` on `ingestion_state`. Re-running is always safe.
- **Parameter-limit chunking.** `CandleRepository.upsertMany` and `KnownGapRepository.recordMany` internally chunk at 5k / 10k rows to stay under Postgres's 65535-parameter protocol cap.

## Shutdown

`src/util/shutdown.ts` wires SIGINT and SIGTERM to `AbortController.abort()`. The abort signal propagates through:

- `LiveIngestJob.run()` — breaks the polling loop after the current iteration.
- `abortableSleep()` — resolves immediately when aborted, so the loop doesn't wait the full interval.
- `BackfillJob.run()` — aborts mid-stream, drops any in-flight batch, does not mark `backfill_complete`.
- The orchestrator awaits `Promise.all(liveJobs)` so shutdown blocks until all loops exit. The pg pool is closed in `main()`'s `finally`.

A second signal exits immediately with `process.exit(1)` — the pragmatic escape when something is stuck.

## Testing

Two tiers:

- **Unit tests** (`test/unit/`) — pure logic (`parseTimeframe`), mapping functions (Yahoo and Alpaca quote → `Candle`), HTTP client with a mocked `fetch` (Alpaca), config validation, provider registry.
- **Integration tests** (`test/integration/`) — real Postgres, `TRUNCATE` between tests. Cover the repositories, `BackfillJob`, `GapScanner`, `LiveIngestJob`, and a live Yahoo fetch for provenance. `fileParallelism: false` serializes file execution so integration tests don't trample each other.

The test suite deliberately does not mock `pg`. Mocking would let tests "pass" while hiding SQL bugs; hitting a real database proves the SQL, the schema constraints, and the composite-PK dedup behavior all work.
