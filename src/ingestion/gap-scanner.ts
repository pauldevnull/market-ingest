import type { Candle, SeriesKey } from '../domain/candle.js';
import type { Timeframe } from '../domain/timeframe.js';
import type { Logger } from '../logging/logger.js';
import type { Provider } from '../providers/provider.js';
import type { CandleRepository } from '../repositories/candle-repository.js';
import type { KnownGapRepository } from '../repositories/known-gap-repository.js';

export interface GapScannerOptions {
  readonly provider: Provider;
  readonly candleRepo: CandleRepository;
  readonly knownGapRepo: KnownGapRepository;
  readonly key: SeriesKey;
  readonly timeframe: Timeframe;
  readonly logger: Logger;
}

export interface GapScanResult {
  readonly foundGaps: number;
  readonly filled: number;
  readonly confirmedMissing: number;
}

export class GapScanner {
  private readonly log: Logger;

  constructor(private readonly options: GapScannerOptions) {
    this.log = options.logger.child({
      component: 'gap-scanner',
      symbol: options.key.symbol,
      timeframe: options.key.timeframe,
    });
  }

  async scanAndFill(signal?: AbortSignal): Promise<GapScanResult> {
    const { provider, candleRepo, knownGapRepo, key, timeframe } = this.options;

    const gaps = await candleRepo.findGaps(key, timeframe);
    if (gaps.length === 0) {
      this.log.debug('gap scan: no gaps found');
      return { foundGaps: 0, filled: 0, confirmedMissing: 0 };
    }
    if (signal?.aborted) {
      return { foundGaps: gaps.length, filled: 0, confirmedMissing: 0 };
    }

    const first = gaps[0]!;
    const last = gaps[gaps.length - 1]!;
    this.log.info(
      { gapCount: gaps.length, from: first, to: last },
      'gap scan: re-fetching range from provider',
    );

    // Collect only candles that correspond to a known gap. The fetched range
    // typically includes many already-stored candles (we only requested a wide
    // range so the provider's response is unambiguously "alive"); re-upserting
    // all of them is wasted work and can push past Postgres's param limit on
    // big series. The gap set filters down to just what we actually need to
    // write, and its lookup also tells us which gaps remain.
    const gapTimes = new Set<number>();
    for (const g of gaps) gapTimes.add(g.getTime());

    const fills: Candle[] = [];
    let providerResponded = false;
    for await (const candle of provider.fetchCandles({
      symbol: key.symbol,
      timeframe,
      startTime: first,
      endTime: new Date(last.getTime() + timeframe.milliseconds),
    })) {
      providerResponded = true;
      if (signal?.aborted) break;
      if (gapTimes.has(candle.openTime.getTime())) {
        fills.push(candle);
      }
    }

    // A genuine outage throws (network / 5xx) and is caught in the orchestrator,
    // so reaching here means the provider responded. An empty response or a
    // response that covered no gaps is the legitimate "confirmed missing" signal.
    if (fills.length > 0) {
      await candleRepo.upsertMany(fills);
    }

    const filledTimes = new Set<number>();
    for (const candle of fills) filledTimes.add(candle.openTime.getTime());
    const stillMissing = gaps.filter((g) => !filledTimes.has(g.getTime()));
    if (stillMissing.length > 0) {
      await knownGapRepo.recordMany(key, stillMissing, 'confirmed-missing by gap scanner');
    }

    const filled = gaps.length - stillMissing.length;
    this.log.info(
      { filled, confirmedMissing: stillMissing.length, providerResponded },
      'gap scan: complete',
    );
    return { foundGaps: gaps.length, filled, confirmedMissing: stillMissing.length };
  }
}
