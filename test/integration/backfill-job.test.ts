import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Candle, SeriesKey } from '../../src/domain/candle.js';
import { parseTimeframe } from '../../src/domain/timeframe.js';
import { BackfillJob } from '../../src/ingestion/backfill-job.js';
import { createLogger } from '../../src/logging/logger.js';
import type {
  FetchCandlesParams,
  Provider,
  StreamLiveCandlesParams,
} from '../../src/providers/provider.js';
import { CandleRepository } from '../../src/repositories/candle-repository.js';
import { IngestionStateRepository } from '../../src/repositories/ingestion-state-repository.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });
const TIMEFRAME = parseTimeframe('1m');
const BASE_TIME = new Date('2024-01-01T00:00:00.000Z');

class FakeProvider implements Provider {
  readonly name = 'fake';
  public fetchCalls = 0;

  constructor(private readonly candles: readonly Candle[]) {}

  // eslint-disable-next-line @typescript-eslint/require-await
  async *fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle> {
    this.fetchCalls += 1;
    const endMs = (params.endTime ?? new Date()).getTime();
    for (const candle of this.candles) {
      const t = candle.openTime.getTime();
      if (t >= params.startTime.getTime() && t < endMs) {
        yield candle;
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async getEarliestAvailableTimestamp(): Promise<Date> {
    return this.candles[0]?.openTime ?? new Date(0);
  }

  supportsStreaming(): boolean {
    return false;
  }

  streamLiveCandles(_params: StreamLiveCandlesParams): AsyncIterable<Candle> {
    throw new Error('not used');
  }
}

function buildCandles(providerId: number, count: number): Candle[] {
  return Array.from({ length: count }, (_, i) => ({
    providerId,
    symbol: 'AAPL',
    timeframe: TIMEFRAME.code,
    openTime: new Date(BASE_TIME.getTime() + i * TIMEFRAME.milliseconds),
    closeTime: new Date(BASE_TIME.getTime() + (i + 1) * TIMEFRAME.milliseconds - 1),
    open: '100.00000000',
    high: '101.00000000',
    low: '99.00000000',
    close: '100.50000000',
    volume: '1000',
    trades: null,
  }));
}

describe('BackfillJob', () => {
  let pool: pg.Pool;
  let candleRepo: CandleRepository;
  let stateRepo: IngestionStateRepository;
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
    key = { providerId, symbol: 'AAPL', timeframe: TIMEFRAME.code };
    candleRepo = new CandleRepository(pool, logger);
    stateRepo = new IngestionStateRepository(pool);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE candles, ingestion_state, known_gaps');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists all candles returned by the provider', async () => {
    const candles = buildCandles(providerId, 25);
    const provider = new FakeProvider(candles);

    const job = new BackfillJob({
      provider,
      candleRepo,
      stateRepo,
      key,
      timeframe: TIMEFRAME,
      batchSize: 10,
      logger,
    });
    await job.run();

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]?.count).toBe('25');
  });

  it('records ingestion_state bounds and marks backfill complete', async () => {
    const candles = buildCandles(providerId, 5);
    const provider = new FakeProvider(candles);

    await new BackfillJob({
      provider,
      candleRepo,
      stateRepo,
      key,
      timeframe: TIMEFRAME,
      batchSize: 10,
      logger,
    }).run();

    const state = await stateRepo.get(key);
    expect(state?.backfillComplete).toBe(true);
    expect(state?.earliestOpenTime?.toISOString()).toBe(candles[0]?.openTime.toISOString());
    expect(state?.latestOpenTime?.toISOString()).toBe(candles[4]?.openTime.toISOString());
  });

  it('resumes from the latest stored open_time on a second run', async () => {
    const candles = buildCandles(providerId, 5);
    const firstBatch = candles.slice(0, 3);
    await candleRepo.upsertMany(firstBatch);

    const provider = new FakeProvider(candles);
    await new BackfillJob({
      provider,
      candleRepo,
      stateRepo,
      key,
      timeframe: TIMEFRAME,
      batchSize: 10,
      logger,
    }).run();

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    // 3 pre-loaded + 2 fetched on resume = 5 total; no duplicates.
    expect(rows[0]?.count).toBe('5');
  });

  it('exits cleanly without persisting when aborted mid-flight', async () => {
    const candles = buildCandles(providerId, 100);
    const provider = new FakeProvider(candles);
    const controller = new AbortController();
    controller.abort();

    await new BackfillJob({
      provider,
      candleRepo,
      stateRepo,
      key,
      timeframe: TIMEFRAME,
      batchSize: 10,
      logger,
    }).run(controller.signal);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    // Aborted before any batch is flushed.
    expect(rows[0]?.count).toBe('0');
    const state = await stateRepo.get(key);
    expect(state?.backfillComplete ?? false).toBe(false);
  });
});
