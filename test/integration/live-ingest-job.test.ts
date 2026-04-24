import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Candle, SeriesKey } from '../../src/domain/candle.js';
import { parseTimeframe } from '../../src/domain/timeframe.js';
import { defaultPollIntervalMs, LiveIngestJob } from '../../src/ingestion/live-ingest-job.js';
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

class StaticProvider implements Provider {
  readonly name = 'static';
  public fetchCount = 0;

  constructor(private readonly candles: readonly Candle[]) {}

  // eslint-disable-next-line @typescript-eslint/require-await
  async *fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle> {
    this.fetchCount += 1;
    const endMs = (params.endTime ?? new Date()).getTime();
    for (const c of this.candles) {
      const t = c.openTime.getTime();
      if (t >= params.startTime.getTime() && t < endMs) {
        yield c;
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

function pastCandleAt(providerId: number, minutesAgo: number): Candle {
  const openTime = new Date(Date.now() - minutesAgo * TIMEFRAME.milliseconds);
  return {
    providerId,
    symbol: 'AAPL',
    timeframe: TIMEFRAME.code,
    openTime,
    closeTime: new Date(openTime.getTime() + TIMEFRAME.milliseconds - 1),
    open: '100.00000000',
    high: '101.00000000',
    low: '99.00000000',
    close: '100.50000000',
    volume: '1000',
    trades: null,
  };
}

function openCandleNow(providerId: number): Candle {
  // A candle whose close_time is in the future (current open bucket).
  const openTime = new Date(Date.now() - 1_000);
  return {
    providerId,
    symbol: 'AAPL',
    timeframe: TIMEFRAME.code,
    openTime,
    closeTime: new Date(openTime.getTime() + TIMEFRAME.milliseconds - 1),
    open: '100.00000000',
    high: '101.00000000',
    low: '99.00000000',
    close: '100.50000000',
    volume: '1000',
    trades: null,
  };
}

describe('LiveIngestJob', () => {
  let pool: pg.Pool;
  let candleRepo: CandleRepository;
  let stateRepo: IngestionStateRepository;
  let providerId: number;
  let key: SeriesKey;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL not set');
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

  function makeJob(provider: Provider, pollIntervalMs = 50): LiveIngestJob {
    return new LiveIngestJob({
      provider,
      candleRepo,
      stateRepo,
      key,
      timeframe: TIMEFRAME,
      pollIntervalMs,
      logger,
    });
  }

  it('pollOnce persists closed candles and records ingestion_state', async () => {
    const candles = [9, 8, 7, 6, 5].map((m) => pastCandleAt(providerId, m));
    const provider = new StaticProvider(candles);

    const result = await makeJob(provider).pollOnce();

    expect(result.persisted).toBe(5);
    expect(result.skippedOpen).toBe(0);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]?.count).toBe('5');

    const state = await stateRepo.get(key);
    expect(state?.latestOpenTime?.getTime()).toBe(candles[4]?.openTime.getTime());
  });

  it('pollOnce skips candles whose close_time is in the future', async () => {
    const closed = pastCandleAt(providerId, 2);
    const open = openCandleNow(providerId);
    const provider = new StaticProvider([closed, open]);

    const result = await makeJob(provider).pollOnce();

    expect(result.persisted).toBe(1);
    expect(result.skippedOpen).toBe(1);
  });

  it('pollOnce resumes from latestOpenTime + 1 timeframe', async () => {
    // Pre-seed with 3 recent candles.
    const seed = [5, 4, 3].map((m) => pastCandleAt(providerId, m));
    await candleRepo.upsertMany(seed);

    // Provider has the original 3 plus 2 newer ones.
    const fresh = [2, 1].map((m) => pastCandleAt(providerId, m));
    const provider = new StaticProvider([...seed, ...fresh]);

    const result = await makeJob(provider).pollOnce();
    expect(result.persisted).toBe(2);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]?.count).toBe('5');
  });

  it('run() loops until abort and survives a transient poll error', async () => {
    // First call throws; subsequent calls return data.
    class FlakyProvider implements Provider {
      readonly name = 'flaky';
      public fetchCount = 0;
      // eslint-disable-next-line @typescript-eslint/require-await
      async *fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle> {
        this.fetchCount += 1;
        if (this.fetchCount === 1) throw new Error('simulated transient failure');
        const endMs = (params.endTime ?? new Date()).getTime();
        for (const c of this.pool) {
          if (c.openTime.getTime() >= params.startTime.getTime() && c.openTime.getTime() < endMs) {
            yield c;
          }
        }
      }
      constructor(private readonly pool: readonly Candle[]) {}
      // eslint-disable-next-line @typescript-eslint/require-await
      async getEarliestAvailableTimestamp(): Promise<Date> {
        return this.pool[0]?.openTime ?? new Date(0);
      }
      supportsStreaming(): boolean {
        return false;
      }
      streamLiveCandles(_params: StreamLiveCandlesParams): AsyncIterable<Candle> {
        throw new Error('not used');
      }
    }

    const candles = [3, 2, 1].map((m) => pastCandleAt(providerId, m));
    const provider = new FlakyProvider(candles);
    const controller = new AbortController();
    const job = makeJob(provider, 30);

    const runPromise = job.run(controller.signal);
    // Let it iterate a few times past the first failing call.
    setTimeout(() => controller.abort(), 150);
    await runPromise;

    expect(provider.fetchCount).toBeGreaterThanOrEqual(2);
    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]?.count).toBe('3');
  });
});

describe('defaultPollIntervalMs', () => {
  it.each([
    ['1s', 15_000], // floored at 15s
    ['1m', 20_000], // 60s / 3
    ['5m', 100_000], // 300s / 3
    ['1h', 5 * 60_000], // ceilinged at 5min
    ['1d', 5 * 60_000], // ceilinged at 5min
  ])('%s -> %d ms', (code, expectedMs) => {
    expect(defaultPollIntervalMs(parseTimeframe(code))).toBe(expectedMs);
  });
});
