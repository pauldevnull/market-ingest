import type { Candle, SeriesKey } from '../domain/candle.js';
import type { Timeframe } from '../domain/timeframe.js';
import type { Logger } from '../logging/logger.js';
import type { Provider } from '../providers/provider.js';
import type { CandleRepository } from '../repositories/candle-repository.js';
import type { IngestionStateRepository } from '../repositories/ingestion-state-repository.js';

export interface BackfillJobOptions {
  readonly provider: Provider;
  readonly candleRepo: CandleRepository;
  readonly stateRepo: IngestionStateRepository;
  readonly key: SeriesKey;
  readonly timeframe: Timeframe;
  readonly batchSize: number;
  readonly logger: Logger;
}

export class BackfillJob {
  private readonly log: Logger;

  constructor(private readonly options: BackfillJobOptions) {
    this.log = options.logger.child({
      component: 'backfill',
      symbol: options.key.symbol,
      timeframe: options.key.timeframe,
    });
  }

  async run(signal?: AbortSignal): Promise<void> {
    const { provider, candleRepo, stateRepo, key, timeframe, batchSize } = this.options;

    const existingLatest = await candleRepo.findLatestOpenTime(key);
    const providerEarliest = await provider.getEarliestAvailableTimestamp(key.symbol, timeframe);
    // If the stored data is older than what the provider still serves (common
    // for intraday timeframes where providers only retain a rolling window),
    // jump forward to the oldest still-available bucket rather than asking
    // for data the provider will reject.
    const nextAfterStored = existingLatest
      ? new Date(existingLatest.getTime() + timeframe.milliseconds)
      : providerEarliest;
    const startTime = nextAfterStored < providerEarliest ? providerEarliest : nextAfterStored;
    if (existingLatest && startTime > nextAfterStored) {
      this.log.warn(
        { storedLatest: existingLatest, providerEarliest, startTime },
        'stored data predates provider window; advancing cursor (an unfillable gap remains)',
      );
    }
    const endTime = new Date();

    if (startTime >= endTime) {
      this.log.info({ startTime, endTime }, 'backfill: already up to date');
      await stateRepo.markBackfillComplete(key);
      return;
    }

    this.log.info({ startTime, endTime, batchSize }, 'backfill: starting');

    const batch: Candle[] = [];
    let totalUpserted = 0;

    for await (const candle of provider.fetchCandles({
      symbol: key.symbol,
      timeframe,
      startTime,
      endTime,
    })) {
      if (signal?.aborted) {
        this.log.info({ totalUpserted }, 'backfill: aborted');
        break;
      }
      batch.push(candle);
      if (batch.length >= batchSize) {
        await this.flush(batch);
        totalUpserted += batch.length;
        batch.length = 0;
      }
    }

    if (batch.length > 0 && !signal?.aborted) {
      await this.flush(batch);
      totalUpserted += batch.length;
    }

    if (signal?.aborted) return;

    await stateRepo.markBackfillComplete(key);
    this.log.info({ totalUpserted }, 'backfill: complete');
  }

  private async flush(batch: readonly Candle[]): Promise<void> {
    await this.options.candleRepo.upsertMany(batch);
    const first = batch[0];
    const last = batch[batch.length - 1];
    if (first && last) {
      await this.options.stateRepo.recordRange(this.options.key, first.openTime, last.openTime);
      this.log.debug(
        { count: batch.length, from: first.openTime, to: last.openTime },
        'batch upserted',
      );
    }
  }
}
