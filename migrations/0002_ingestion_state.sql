-- Per-series progress tracker. One row per (provider, symbol, timeframe).
-- Kept separate from `candles` so the hot write table stays narrow and the
-- orchestrator can answer "where did we leave off?" with a single-row lookup.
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

-- Buckets the provider has confirmed do not exist (e.g. exchange downtime,
-- no-trade intervals on illiquid pairs). Without this, the gap scanner would
-- re-request the same missing timestamps forever.
CREATE TABLE known_gaps (
  provider_id  SMALLINT    NOT NULL REFERENCES providers(id),
  symbol       TEXT        NOT NULL,
  timeframe    TEXT        NOT NULL,
  open_time    TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note         TEXT,
  PRIMARY KEY (provider_id, symbol, timeframe, open_time)
);
