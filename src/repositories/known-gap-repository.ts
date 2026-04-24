import type { Pool, PoolClient } from 'pg';

import type { SeriesKey } from '../domain/candle.js';

type Queryable = Pool | PoolClient;

// 5 columns per row; protocol caps at 65535 params per bind message.
// 10_000 is well inside the limit with headroom.
const MAX_GAPS_PER_INSERT = 10_000;

export class KnownGapRepository {
  constructor(private readonly db: Queryable) {}

  /**
   * Mark one or more candle buckets as confirmed-missing by the provider.
   * Idempotent; re-recording a known gap is a no-op.
   */
  async recordMany(key: SeriesKey, openTimes: readonly Date[], note?: string): Promise<void> {
    if (openTimes.length === 0) return;
    for (let i = 0; i < openTimes.length; i += MAX_GAPS_PER_INSERT) {
      await this.insertChunk(key, openTimes.slice(i, i + MAX_GAPS_PER_INSERT), note);
    }
  }

  private async insertChunk(
    key: SeriesKey,
    openTimes: readonly Date[],
    note: string | undefined,
  ): Promise<void> {
    const values: unknown[] = [];
    const placeholders: string[] = [];
    for (let i = 0; i < openTimes.length; i += 1) {
      const base = i * 5;
      placeholders.push(
        `($${(base + 1).toString()}, $${(base + 2).toString()}, $${(base + 3).toString()}, $${(base + 4).toString()}, $${(base + 5).toString()})`,
      );
      values.push(key.providerId, key.symbol, key.timeframe, openTimes[i], note ?? null);
    }
    await this.db.query(
      `INSERT INTO known_gaps (provider_id, symbol, timeframe, open_time, note)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (provider_id, symbol, timeframe, open_time) DO NOTHING`,
      values,
    );
  }

  async count(key: SeriesKey): Promise<number> {
    const { rows } = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM known_gaps
       WHERE provider_id = $1 AND symbol = $2 AND timeframe = $3`,
      [key.providerId, key.symbol, key.timeframe],
    );
    return Number(rows[0]?.count ?? 0);
  }
}
