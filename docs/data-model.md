# Data model

Five tables, all owned by migrations in `migrations/`.

## `providers`

```sql
CREATE TABLE providers (
  id         SMALLSERIAL PRIMARY KEY,
  name       TEXT        NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

A tiny lookup table so `candles.provider_id` stays a 2-byte foreign key instead of a repeated TEXT column on every row. `0003_provider_seed.sql` inserts `yahoo` and `alpaca`; adding a new provider requires a new migration.

## `candles`

```sql
CREATE TABLE candles (
  provider_id SMALLINT      NOT NULL REFERENCES providers(id),
  symbol      TEXT          NOT NULL,
  timeframe   TEXT          NOT NULL,
  open_time   TIMESTAMPTZ   NOT NULL,
  close_time  TIMESTAMPTZ   NOT NULL,
  open        NUMERIC(24,8) NOT NULL,
  high        NUMERIC(24,8) NOT NULL,
  low         NUMERIC(24,8) NOT NULL,
  close       NUMERIC(24,8) NOT NULL,
  volume      NUMERIC(32,8) NOT NULL,
  trades      INTEGER,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, symbol, timeframe, open_time)
);

CREATE INDEX candles_latest_idx
  ON candles (provider_id, symbol, timeframe, open_time DESC);
```

### Why these types

- **`NUMERIC(24,8)` for prices.** Binary floats can't represent base-10 decimals exactly, which matters for finance. `NUMERIC` is arbitrary-precision decimal. Scale 8 covers crypto precision and is generous for equities. Prices move through the system as decimal strings end-to-end — `pg` returns `NUMERIC` as strings by default, and mapping functions use `value.toFixed(8)` — so no binary-float rounding ever enters.
- **`NUMERIC(32,8)` for volume.** Wider scale because high-supply / low-price assets can have enormous volumes; `String(volume)` preserves fractional crypto volume and integer share counts equally.
- **`TIMESTAMPTZ` for all times.** Stored as UTC regardless of server timezone. `pg` returns TIMESTAMPTZ as JS `Date`, which is timezone-agnostic (epoch ms). No ambiguity.
- **`INTEGER NULL` for `trades`.** Alpaca reports trade count per bar; Yahoo doesn't. `null` means "provider didn't tell us", distinct from `0` ("zero trades").

### Why this primary key

`(provider_id, symbol, timeframe, open_time)` is the natural key for an OHLCV bar. Declaring it as the **primary key** (not just a unique index) gives us:

- **The duplicate-prevention guarantee.** Every write is an upsert via `ON CONFLICT DO UPDATE`. Two ingesters writing the same bucket converge to the latest write; reruns are idempotent.
- **Free clustering.** Postgres physically orders heap rows by PK on initial insert; range scans by series are cache-friendly.
- **FK-ready.** A downstream system that wants to reference a specific candle can FK against the natural key without needing a synthetic id.

### Why the descending index

The hottest read in live mode is `SELECT MAX(open_time) FROM candles WHERE provider_id=? AND symbol=? AND timeframe=?`. With `candles_latest_idx (provider_id, symbol, timeframe, open_time DESC)` this becomes an index-only scan of a single row. Fires on every live poll.

## `ingestion_state`

```sql
CREATE TABLE ingestion_state (
  provider_id        SMALLINT    NOT NULL REFERENCES providers(id),
  symbol             TEXT        NOT NULL,
  timeframe          TEXT        NOT NULL,
  earliest_open_time TIMESTAMPTZ,
  latest_open_time   TIMESTAMPTZ,
  backfill_complete  BOOLEAN     NOT NULL DEFAULT FALSE,
  last_live_tick_at  TIMESTAMPTZ,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, symbol, timeframe)
);
```

One row per series tracking progress. Kept separate from `candles` so the hot write table stays narrow and so "where did we leave off?" is a single-row lookup.

`recordRange` uses `LEAST`/`GREATEST` to widen the known window defensively:

```sql
INSERT INTO ingestion_state (...)
VALUES (...)
ON CONFLICT (provider_id, symbol, timeframe) DO UPDATE SET
  earliest_open_time = LEAST(ingestion_state.earliest_open_time, EXCLUDED.earliest_open_time),
  latest_open_time   = GREATEST(ingestion_state.latest_open_time, EXCLUDED.latest_open_time),
  updated_at         = now()
```

An out-of-order batch can't accidentally shrink the bounds.

## `known_gaps`

```sql
CREATE TABLE known_gaps (
  provider_id  SMALLINT    NOT NULL REFERENCES providers(id),
  symbol       TEXT        NOT NULL,
  timeframe    TEXT        NOT NULL,
  open_time    TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note         TEXT,
  PRIMARY KEY (provider_id, symbol, timeframe, open_time)
);
```

Buckets the provider has responded with and NOT included — weekends, holidays, exchange downtime, no-trade intervals. Without this, the gap scanner would re-request the same missing timestamps forever.

Composite PK makes `recordMany` upserts idempotent: `ON CONFLICT DO NOTHING`.

## `schema_migrations`

Managed by `src/db/migrate.ts`. Columns: `name`, `checksum` (SHA-256 of the migration file), `applied_at`. Applied migrations are immutable — editing a file after it's been applied fails the next migrate with a checksum mismatch, forcing a new migration instead of silent drift.

## The gap-detection query

This is the core correctness claim of the service. It lives in `CandleRepository.findGaps`:

```sql
WITH pairs AS (
  SELECT
    open_time AS curr,
    LAG(open_time) OVER (ORDER BY open_time) AS prev
  FROM candles
  WHERE provider_id = $1 AND symbol = $2 AND timeframe = $3
),
missing_buckets AS (
  SELECT generate_series(
    prev + $4::interval,
    curr - $4::interval,
    $4::interval
  ) AS open_time
  FROM pairs
  WHERE prev IS NOT NULL
    AND (curr - prev) > $4::interval
)
SELECT mb.open_time
FROM missing_buckets mb
LEFT JOIN known_gaps kg
  ON kg.provider_id = $1 AND kg.symbol = $2 AND kg.timeframe = $3
 AND kg.open_time = mb.open_time
WHERE kg.open_time IS NULL
ORDER BY mb.open_time;
```

Read top-down:

1. **`pairs`** uses a window function to attach each candle's `open_time` to its predecessor. The first row has `prev = NULL`.
2. **`missing_buckets`** filters for pairs whose delta is strictly greater than one timeframe (i.e., at least one bucket is missing between them) and enumerates the missing timestamps with `generate_series`.
3. The final `SELECT` subtracts anything already recorded in `known_gaps`.

Why walk pairs instead of `generate_series(MIN, MAX, step)`? Because a fixed-origin series anchored to the earliest stored `open_time` falls out of alignment the moment the underlying data shifts — DST transitions for equities shift the market open between 14:30 UTC and 13:30 UTC, and every summer day becomes a phantom gap. Using stored candles as the scaffold makes the query resilient to that.

The remaining edge case: a deletion immediately across a DST transition can be missed because the step-based enumeration between `prev` and `curr` may overshoot the real bucket. Fixing that properly requires a market-calendar-aware provider method, which is roadmap material.
