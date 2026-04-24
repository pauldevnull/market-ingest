-- We pivoted from Binance to Yahoo + Alpaca after 0001_init.sql was applied.
-- Rename the legacy 'binance' seed row to 'yahoo' (preserving the row's id so
-- any existing candle FKs stay coherent), then insert 'yahoo' and 'alpaca'
-- as idempotent no-ops. Running against a fresh DB that never had 'binance'
-- leaves the UPDATE as a no-op and both INSERTs run normally.
UPDATE providers SET name = 'yahoo' WHERE name = 'binance';

INSERT INTO providers (name) VALUES
  ('yahoo'),
  ('alpaca')
ON CONFLICT (name) DO NOTHING;
