import type { Candle, SeriesKey } from '../domain/candle.js';
import type { Timeframe } from '../domain/timeframe.js';
import type { Logger } from '../logging/logger.js';
import type { Provider } from '../providers/provider.js';
import type { CandleRepository } from '../repositories/candle-repository.js';
import type { IngestionStateRepository } from '../repositories/ingestion-state-repository.js';
import { abortableSleep } from '../util/sleep.js';

export interface LiveIngestJobOptions {
  readonly provider: Provider;
  readonly candleRepo: CandleRepository;
  readonly stateRepo: IngestionStateRepository;
  readonly key: SeriesKey;
  readonly timeframe: Timeframe;
  readonly pollIntervalMs: number;
  readonly logger: Logger;
}

export interface PollResult {
  readonly persisted: number;
  readonly skippedOpen: number;
}

/**
 * Polls the provider on a regular cadence for newly-closed candles. Runs until
 * the AbortSignal fires. Errors on any single poll are logged and do not stop
 * the loop — a long-running service shouldn't die on transient upstream hiccups.
 */
export class LiveIngestJob {
  private readonly log: Logger;

  constructor(private readonly options: LiveIngestJobOptions) {
    this.log = options.logger.child({
      component: 'live-ingest',
      symbol: options.key.symbol,
      timeframe: options.key.timeframe,
    });
  }

  async run(signal?: AbortSignal): Promise<void> {
    this.log.info({ pollIntervalMs: this.options.pollIntervalMs }, 'live ingest: starting');
    while (!signal?.aborted) {
      try {
        await this.pollOnce(signal);
      } catch (err) {
        this.log.error({ err }, 'live poll failed; will retry after next interval');
      }
      if (signal?.aborted) break;
      await abortableSleep(this.options.pollIntervalMs, signal);
    }
    this.log.info('live ingest: stopped');
  }

  async pollOnce(signal?: AbortSignal): Promise<PollResult> {
    const { provider, candleRepo, stateRepo, key, timeframe } = this.options;

    const latest = await candleRepo.findLatestOpenTime(key);
    const nowMs = Date.now();

    // If this series has no prior data, fall back to the last ~10 buckets so
    // the first poll doesn't try to backfill history — that's BackfillJob's job.
    let startTime = latest
      ? new Date(latest.getTime() + timeframe.milliseconds)
      : new Date(nowMs - timeframe.milliseconds * 10);
    // Don't ask the provider for data older than its retention window — that's
    // guaranteed to error. If stored data has drifted out of the window, skip
    // forward to the oldest still-available bucket.
    const providerEarliest = await provider.getEarliestAvailableTimestamp(key.symbol, timeframe);
    if (startTime < providerEarliest) {
      this.log.warn(
        { storedNext: startTime, providerEarliest },
        'live poll: stored cursor predates provider window; advancing',
      );
      startTime = providerEarliest;
    }
    const endTime = new Date(nowMs);

    if (startTime >= endTime) {
      this.log.debug('live poll: nothing to fetch');
      return { persisted: 0, skippedOpen: 0 };
    }

    const closed: Candle[] = [];
    let skippedOpen = 0;
    for await (const candle of provider.fetchCandles({
      symbol: key.symbol,
      timeframe,
      startTime,
      endTime,
    })) {
      if (signal?.aborted) break;
      // Only persist candles whose bucket has definitely closed. A provider
      // returning a still-open current-bucket candle would otherwise be
      // stored with incomplete OHLCV.
      if (candle.closeTime.getTime() < nowMs) {
        closed.push(candle);
      } else {
        skippedOpen += 1;
      }
    }

    if (closed.length === 0) {
      this.log.debug({ skippedOpen }, 'live poll: no new closed candles');
      return { persisted: 0, skippedOpen };
    }

    await candleRepo.upsertMany(closed);
    const first = closed[0]!;
    const last = closed[closed.length - 1]!;
    await stateRepo.recordRange(key, first.openTime, last.openTime);
    this.log.info(
      { persisted: closed.length, skippedOpen, latest: last.openTime },
      'live poll: persisted new closed candles',
    );
    return { persisted: closed.length, skippedOpen };
  }
}

/**
 * Default poll cadence per timeframe: roughly once per (timeframe / 3), floored
 * at 15s so we don't hammer providers on 1s series, and ceilinged at 5min so
 * daily/weekly timeframes still get reasonably prompt updates.
 */
export function defaultPollIntervalMs(tf: Timeframe): number {
  const MIN_MS = 15_000;
  const MAX_MS = 5 * 60_000;
  return Math.min(Math.max(Math.floor(tf.milliseconds / 3), MIN_MS), MAX_MS);
}
