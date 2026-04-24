import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Candle, SeriesKey } from '../../src/domain/candle.js';
import { parseTimeframe } from '../../src/domain/timeframe.js';
import { createLogger } from '../../src/logging/logger.js';
import { CandleRepository } from '../../src/repositories/candle-repository.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });

const SYMBOL = 'BTCUSDT';
const TIMEFRAME = parseTimeframe('1m');
const BASE_TIME = new Date('2024-01-01T00:00:00.000Z');

function candleAt(
  providerId: number,
  offsetBuckets: number,
  overrides: Partial<Candle> = {},
): Candle {
  const openTime = new Date(BASE_TIME.getTime() + offsetBuckets * TIMEFRAME.milliseconds);
  const closeTime = new Date(openTime.getTime() + TIMEFRAME.milliseconds - 1);
  return {
    providerId,
    symbol: SYMBOL,
    timeframe: TIMEFRAME.code,
    openTime,
    closeTime,
    open: '100.00000000',
    high: '101.00000000',
    low: '99.00000000',
    close: '100.50000000',
    volume: '12.34567890',
    trades: 42,
    ...overrides,
  };
}

describe('CandleRepository', () => {
  let pool: pg.Pool;
  let repo: CandleRepository;
  let providerId: number;
  let key: SeriesKey;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL not set for integration tests');
    pool = new pg.Pool({ connectionString: url });
    const { rows } = await pool.query<{ id: number }>(
      `SELECT id FROM providers WHERE name = 'yahoo'`,
    );
    const row = rows[0];
    if (!row) throw new Error('yahoo provider row missing; run `npm run migrate`');
    providerId = row.id;
    key = { providerId, symbol: SYMBOL, timeframe: TIMEFRAME.code };
    repo = new CandleRepository(pool, logger);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE candles, known_gaps');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('upsertMany returns 0 for empty input', async () => {
    expect(await repo.upsertMany([])).toBe(0);
  });

  it('inserts and reads back latest/earliest open_time', async () => {
    const candles = [0, 1, 2, 3, 4].map((n) => candleAt(providerId, n));
    const inserted = await repo.upsertMany(candles);
    expect(inserted).toBe(5);

    expect((await repo.findEarliestOpenTime(key))?.toISOString()).toBe(BASE_TIME.toISOString());
    expect((await repo.findLatestOpenTime(key))?.toISOString()).toBe(
      new Date(BASE_TIME.getTime() + 4 * TIMEFRAME.milliseconds).toISOString(),
    );
  });

  it('is idempotent: re-running upsertMany does not duplicate rows', async () => {
    const candles = [0, 1, 2].map((n) => candleAt(providerId, n));
    await repo.upsertMany(candles);
    await repo.upsertMany(candles);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]?.count).toBe('3');
  });

  it('upsert updates the values of a previously inserted candle', async () => {
    await repo.upsertMany([candleAt(providerId, 0, { close: '100.00000000' })]);
    await repo.upsertMany([candleAt(providerId, 0, { close: '999.00000000' })]);

    const { rows } = await pool.query<{ close: string; trades: number }>(
      `SELECT close, trades FROM candles WHERE provider_id = $1 AND open_time = $2`,
      [providerId, BASE_TIME],
    );
    expect(rows[0]?.close).toBe('999.00000000');
  });

  it('findLatestOpenTime returns null for an empty series', async () => {
    expect(await repo.findLatestOpenTime(key)).toBeNull();
    expect(await repo.findEarliestOpenTime(key)).toBeNull();
  });

  it('findGaps returns an empty array for a contiguous series', async () => {
    const candles = [0, 1, 2, 3].map((n) => candleAt(providerId, n));
    await repo.upsertMany(candles);
    expect(await repo.findGaps(key, TIMEFRAME)).toEqual([]);
  });

  it('findGaps detects missing buckets between earliest and latest', async () => {
    const candles = [0, 1, 3, 4].map((n) => candleAt(providerId, n));
    await repo.upsertMany(candles);

    const gaps = await repo.findGaps(key, TIMEFRAME);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.toISOString()).toBe(
      new Date(BASE_TIME.getTime() + 2 * TIMEFRAME.milliseconds).toISOString(),
    );
  });

  it('findGaps excludes buckets confirmed as known_gaps', async () => {
    const candles = [0, 1, 3].map((n) => candleAt(providerId, n));
    await repo.upsertMany(candles);

    const missingTime = new Date(BASE_TIME.getTime() + 2 * TIMEFRAME.milliseconds);
    await pool.query(
      `INSERT INTO known_gaps (provider_id, symbol, timeframe, open_time)
       VALUES ($1, $2, $3, $4)`,
      [providerId, SYMBOL, TIMEFRAME.code, missingTime],
    );

    expect(await repo.findGaps(key, TIMEFRAME)).toEqual([]);
  });
});
