import type { Pool, PoolClient } from 'pg';

import type { SeriesKey } from '../domain/candle.js';

type Queryable = Pool | PoolClient;

export interface IngestionState {
  readonly earliestOpenTime: Date | null;
  readonly latestOpenTime: Date | null;
  readonly backfillComplete: boolean;
  readonly lastLiveTickAt: Date | null;
  readonly updatedAt: Date;
}

interface IngestionStateRow {
  earliest_open_time: Date | null;
  latest_open_time: Date | null;
  backfill_complete: boolean;
  last_live_tick_at: Date | null;
  updated_at: Date;
}

export class IngestionStateRepository {
  constructor(private readonly db: Queryable) {}

  async get(key: SeriesKey): Promise<IngestionState | null> {
    const { rows } = await this.db.query<IngestionStateRow>(
      `SELECT earliest_open_time, latest_open_time, backfill_complete, last_live_tick_at, updated_at
       FROM ingestion_state
       WHERE provider_id = $1 AND symbol = $2 AND timeframe = $3`,
      [key.providerId, key.symbol, key.timeframe],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      earliestOpenTime: row.earliest_open_time,
      latestOpenTime: row.latest_open_time,
      backfillComplete: row.backfill_complete,
      lastLiveTickAt: row.last_live_tick_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Widen the recorded [earliest, latest] window with a new batch's bounds.
   * Uses LEAST/GREATEST so out-of-order batches don't shrink the known range.
   */
  async recordRange(key: SeriesKey, earliest: Date, latest: Date): Promise<void> {
    await this.db.query(
      `INSERT INTO ingestion_state (provider_id, symbol, timeframe, earliest_open_time, latest_open_time)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider_id, symbol, timeframe) DO UPDATE SET
         earliest_open_time = LEAST(ingestion_state.earliest_open_time, EXCLUDED.earliest_open_time),
         latest_open_time   = GREATEST(ingestion_state.latest_open_time, EXCLUDED.latest_open_time),
         updated_at         = now()`,
      [key.providerId, key.symbol, key.timeframe, earliest, latest],
    );
  }

  async markBackfillComplete(key: SeriesKey): Promise<void> {
    await this.db.query(
      `INSERT INTO ingestion_state (provider_id, symbol, timeframe, backfill_complete)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (provider_id, symbol, timeframe) DO UPDATE SET
         backfill_complete = TRUE,
         updated_at        = now()`,
      [key.providerId, key.symbol, key.timeframe],
    );
  }
}
