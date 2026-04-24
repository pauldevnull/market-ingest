-- Providers represent sources of market data (exchanges, data vendors, etc.).
-- The registry table lets us enforce referential integrity on candles without
-- storing a repeated TEXT name on every row.
CREATE TABLE providers (
  id         SMALLSERIAL PRIMARY KEY,
  name       TEXT        NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Candles are OHLCV bars keyed by (provider, symbol, timeframe, open_time).
-- The composite primary key is the duplicate-prevention guarantee: every
-- insert is an upsert via ON CONFLICT, so re-runs and overlapping fetches
-- are idempotent even under concurrent writers.
--
-- Prices use NUMERIC(24,8) so we never lose precision to binary floats; volume
-- uses a wider scale (32,8) to accommodate low-price / high-supply assets.
-- Timestamps are TIMESTAMPTZ so everything is unambiguously UTC on the wire.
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

-- Descending index on open_time matches the hottest read path:
-- "give me the latest candle for this series", which the live ingest job
-- runs on every tick. The PK already covers equality lookups by open_time.
CREATE INDEX candles_latest_idx
  ON candles (provider_id, symbol, timeframe, open_time DESC);

-- Seed the MVP provider. ON CONFLICT makes this safe if someone applies the
-- migration against an already-seeded database.
INSERT INTO providers (name) VALUES ('binance') ON CONFLICT (name) DO NOTHING;
