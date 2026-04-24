import type { Pool, PoolClient } from 'pg';

import type { Candle, SeriesKey } from '../domain/candle.js';
import type { Timeframe } from '../domain/timeframe.js';
import type { Logger } from '../logging/logger.js';

type Queryable = Pool | PoolClient;

const UPSERT_COLUMNS = [
  'provider_id',
  'symbol',
  'timeframe',
  'open_time',
  'close_time',
  'open',
  'high',
  'low',
  'close',
  'volume',
  'trades',
] as const;

// Postgres wire protocol caps a single bind message at 65535 parameters. With
// 11 columns per row we fit 5957 candles per INSERT; cap well under that for
// headroom (protocol overhead, future schema additions, etc.).
const MAX_CANDLES_PER_INSERT = 5000;

function buildValuesClause(rowCount: number, columnCount: number): string {
  const rows: string[] = [];
  for (let r = 0; r < rowCount; r += 1) {
    const placeholders: string[] = [];
    for (let c = 0; c < columnCount; c += 1) {
      placeholders.push(`$${(r * columnCount + c + 1).toString()}`);
    }
    rows.push(`(${placeholders.join(', ')})`);
  }
  return rows.join(', ');
}

/**
 * Collapse candles that share the composite PK. Providers can emit the same
 * bucket more than once in a single batch — Yahoo's chunked fetch returns
 * boundary candles in both adjacent chunks, and pagination retries can do the
 * same — but Postgres refuses to let a single INSERT ... ON CONFLICT update
 * the same row twice. Later duplicates win, matching upsert semantics.
 */
function dedupeByKey(candles: readonly Candle[]): Candle[] {
  const map = new Map<string, Candle>();
  for (const c of candles) {
    const key = `${c.providerId.toString()}|${c.symbol}|${c.timeframe}|${c.openTime.getTime().toString()}`;
    map.set(key, c);
  }
  return Array.from(map.values());
}

export class CandleRepository {
  constructor(
    private readonly db: Queryable,
    private readonly logger: Logger,
  ) {}

  async upsertMany(candles: readonly Candle[]): Promise<number> {
    if (candles.length === 0) return 0;
    const rows = dedupeByKey(candles);

    let upserted = 0;
    for (let i = 0; i < rows.length; i += MAX_CANDLES_PER_INSERT) {
      upserted += await this.insertChunk(rows.slice(i, i + MAX_CANDLES_PER_INSERT));
    }
    this.logger.debug({ upserted }, 'candles upserted');
    return upserted;
  }

  private async insertChunk(chunk: readonly Candle[]): Promise<number> {
    const values: unknown[] = [];
    for (const c of chunk) {
      values.push(
        c.providerId,
        c.symbol,
        c.timeframe,
        c.openTime,
        c.closeTime,
        c.open,
        c.high,
        c.low,
        c.close,
        c.volume,
        c.trades,
      );
    }
    const valuesClause = buildValuesClause(chunk.length, UPSERT_COLUMNS.length);
    const sql = `
      INSERT INTO candles (${UPSERT_COLUMNS.join(', ')})
      VALUES ${valuesClause}
      ON CONFLICT (provider_id, symbol, timeframe, open_time) DO UPDATE SET
        close_time = EXCLUDED.close_time,
        open       = EXCLUDED.open,
        high       = EXCLUDED.high,
        low        = EXCLUDED.low,
        close      = EXCLUDED.close,
        volume     = EXCLUDED.volume,
        trades     = EXCLUDED.trades,
        updated_at = now()
    `;
    const result = await this.db.query(sql, values);
    return result.rowCount ?? 0;
  }

  async findLatestOpenTime(key: SeriesKey): Promise<Date | null> {
    const { rows } = await this.db.query<{ open_time: Date | null }>(
      `SELECT MAX(open_time) AS open_time FROM candles
       WHERE provider_id = $1 AND symbol = $2 AND timeframe = $3`,
      [key.providerId, key.symbol, key.timeframe],
    );
    return rows[0]?.open_time ?? null;
  }

  async findEarliestOpenTime(key: SeriesKey): Promise<Date | null> {
    const { rows } = await this.db.query<{ open_time: Date | null }>(
      `SELECT MIN(open_time) AS open_time FROM candles
       WHERE provider_id = $1 AND symbol = $2 AND timeframe = $3`,
      [key.providerId, key.symbol, key.timeframe],
    );
    return rows[0]?.open_time ?? null;
  }

  /**
   * Find missing candle buckets between consecutive stored candles for this
   * series. Uses stored open_times as the scaffold and walks the gap between
   * each adjacent pair — this is robust to irregular open times (DST shifts
   * in equities, exchange downtime windows, etc.) that would otherwise show
   * up as phantom gaps under a generate_series-from-epoch approach.
   *
   * Limitations:
   *   - Does not detect missing buckets beyond the latest stored candle;
   *     that range is what BackfillJob handles.
   *   - For series where trading bucket times themselves shift mid-series
   *     (e.g. DST transitions for stocks), the step-based enumeration between
   *     stored candles may overshoot. Such misaligned buckets get absorbed
   *     into known_gaps on first scan and excluded thereafter.
   *
   * Buckets present in known_gaps are filtered out.
   */
  async findGaps(key: SeriesKey, timeframe: Timeframe): Promise<Date[]> {
    const intervalText = `${timeframe.milliseconds.toString()} milliseconds`;
    const { rows } = await this.db.query<{ open_time: Date }>(
      `WITH pairs AS (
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
       ORDER BY mb.open_time`,
      [key.providerId, key.symbol, key.timeframe, intervalText],
    );
    return rows.map((r) => r.open_time);
  }
}
