import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Candle, SeriesKey } from '../../src/domain/candle.js';
import { parseTimeframe } from '../../src/domain/timeframe.js';
import { GapScanner } from '../../src/ingestion/gap-scanner.js';
import { createLogger } from '../../src/logging/logger.js';
import type {
  FetchCandlesParams,
  Provider,
  StreamLiveCandlesParams,
} from '../../src/providers/provider.js';
import { CandleRepository } from '../../src/repositories/candle-repository.js';
import { KnownGapRepository } from '../../src/repositories/known-gap-repository.js';

const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });
const TIMEFRAME = parseTimeframe('1m');
const BASE_TIME = new Date('2024-01-01T00:00:00.000Z');

class FakeProvider implements Provider {
  readonly name = 'fake';

  constructor(private readonly candles: readonly Candle[]) {}

  // eslint-disable-next-line @typescript-eslint/require-await
  async *fetchCandles(params: FetchCandlesParams): AsyncIterable<Candle> {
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

function candleAt(providerId: number, offset: number): Candle {
  const openTime = new Date(BASE_TIME.getTime() + offset * TIMEFRAME.milliseconds);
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

describe('GapScanner', () => {
  let pool: pg.Pool;
  let candleRepo: CandleRepository;
  let knownGapRepo: KnownGapRepository;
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
    knownGapRepo = new KnownGapRepository(pool);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE candles, known_gaps, ingestion_state');
  });

  afterAll(async () => {
    await pool.end();
  });

  function makeScanner(provider: Provider): GapScanner {
    return new GapScanner({
      provider,
      candleRepo,
      knownGapRepo,
      key,
      timeframe: TIMEFRAME,
      logger,
    });
  }

  it('does nothing when there are no gaps', async () => {
    await candleRepo.upsertMany([0, 1, 2].map((n) => candleAt(providerId, n)));
    const provider = new FakeProvider([]);

    const result = await makeScanner(provider).scanAndFill();

    expect(result).toEqual({ foundGaps: 0, filled: 0, confirmedMissing: 0 });
  });

  it('refills buckets that were deleted by re-fetching from the provider', async () => {
    // Insert 5 contiguous candles, then delete the one at offset 2 to simulate a gap.
    const full = [0, 1, 2, 3, 4].map((n) => candleAt(providerId, n));
    await candleRepo.upsertMany(full);
    await pool.query(`DELETE FROM candles WHERE open_time = $1`, [full[2]?.openTime]);

    const provider = new FakeProvider(full);
    const result = await makeScanner(provider).scanAndFill();

    expect(result.foundGaps).toBe(1);
    expect(result.filled).toBe(1);
    expect(result.confirmedMissing).toBe(0);

    const { rows } = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM candles WHERE provider_id = $1`,
      [providerId],
    );
    expect(rows[0]?.count).toBe('5');
  });

  it('records known_gaps for buckets the provider confirms are missing', async () => {
    // Insert 5 candles, delete offset 2. Provider has [0,1,3,4] only — offset 2 is genuinely missing.
    const stored = [0, 1, 3, 4].map((n) => candleAt(providerId, n));
    await candleRepo.upsertMany(stored);
    // But the series should include offset 2 — which neither store nor provider has.
    // Seed the DB to reflect the gap explicitly by also inserting a sentinel so
    // findGaps has both bounds; offsets 0..4 span includes 2 as a missing bucket.

    // Provider returns everything it knows, which excludes offset 2.
    const provider = new FakeProvider(stored);
    const result = await makeScanner(provider).scanAndFill();

    expect(result.foundGaps).toBe(1);
    expect(result.filled).toBe(0);
    expect(result.confirmedMissing).toBe(1);
    expect(await knownGapRepo.count(key)).toBe(1);
  });

  it('propagates provider errors and does not mutate known_gaps on failure', async () => {
    const stored = [0, 1, 3, 4].map((n) => candleAt(providerId, n));
    await candleRepo.upsertMany(stored);

    class ThrowingProvider implements Provider {
      readonly name = 'throwing';
      // eslint-disable-next-line @typescript-eslint/require-await, require-yield
      async *fetchCandles(_params: FetchCandlesParams): AsyncIterable<Candle> {
        throw new Error('simulated upstream failure');
      }
      // eslint-disable-next-line @typescript-eslint/require-await
      async getEarliestAvailableTimestamp(): Promise<Date> {
        return new Date(0);
      }
      supportsStreaming(): boolean {
        return false;
      }
      streamLiveCandles(_params: StreamLiveCandlesParams): AsyncIterable<Candle> {
        throw new Error('not used');
      }
    }

    await expect(makeScanner(new ThrowingProvider()).scanAndFill()).rejects.toThrow(
      /simulated upstream failure/,
    );
    expect(await knownGapRepo.count(key)).toBe(0);
  });

  it('excludes previously-recorded known_gaps from subsequent scans', async () => {
    const stored = [0, 1, 3, 4].map((n) => candleAt(providerId, n));
    await candleRepo.upsertMany(stored);
    const missing = candleAt(providerId, 2).openTime;
    await knownGapRepo.recordMany(key, [missing]);

    const provider = new FakeProvider(stored);
    const result = await makeScanner(provider).scanAndFill();

    expect(result.foundGaps).toBe(0);
    expect(result.filled).toBe(0);
    expect(result.confirmedMissing).toBe(0);
  });
});
