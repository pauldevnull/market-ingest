import type pg from 'pg';

import type { Config } from '../config/index.js';
import type { SeriesKey } from '../domain/candle.js';
import type { Logger } from '../logging/logger.js';
import { createProvider } from '../providers/registry.js';
import { CandleRepository } from '../repositories/candle-repository.js';
import { IngestionStateRepository } from '../repositories/ingestion-state-repository.js';
import { KnownGapRepository } from '../repositories/known-gap-repository.js';
import { ProviderRepository } from '../repositories/provider-repository.js';

import { BackfillJob } from './backfill-job.js';
import { GapScanner } from './gap-scanner.js';
import { defaultPollIntervalMs, LiveIngestJob } from './live-ingest-job.js';

export async function runOrchestrator(
  config: Config,
  pool: pg.Pool,
  logger: Logger,
  signal?: AbortSignal,
): Promise<void> {
  const providerRepo = new ProviderRepository(pool);
  const providerId = await providerRepo.getId(config.provider);

  const providerLogger = logger.child({ component: 'provider', provider: config.provider });
  const provider = createProvider({
    name: config.provider,
    providerId,
    logger: providerLogger,
    alpaca: config.alpaca,
  });

  const candleRepo = new CandleRepository(pool, logger);
  const stateRepo = new IngestionStateRepository(pool);
  const knownGapRepo = new KnownGapRepository(pool);

  logger.info(
    {
      provider: config.provider,
      symbols: config.symbols,
      timeframes: config.timeframes.map((t) => t.code),
    },
    'orchestrator: starting',
  );

  try {
    for (const symbol of config.symbols) {
      for (const timeframe of config.timeframes) {
        if (signal?.aborted) {
          logger.info('orchestrator: aborted before series');
          return;
        }
        const key: SeriesKey = {
          providerId,
          symbol,
          timeframe: timeframe.code,
        };

        // Gap scan first: fill holes in previously-stored data before backfill
        // extends the range forward. For a fresh series this is a no-op.
        try {
          const scanner = new GapScanner({
            provider,
            candleRepo,
            knownGapRepo,
            key,
            timeframe,
            logger,
          });
          await scanner.scanAndFill(signal);
        } catch (err) {
          logger.error(
            { err, symbol, timeframe: timeframe.code },
            'orchestrator: gap scan failed; continuing to backfill',
          );
        }

        try {
          await new BackfillJob({
            provider,
            candleRepo,
            stateRepo,
            key,
            timeframe,
            batchSize: config.backfillBatchSize,
            logger,
          }).run(signal);
        } catch (err) {
          logger.error(
            { err, symbol, timeframe: timeframe.code },
            'orchestrator: backfill job failed; continuing with next',
          );
        }
      }
    }

    logger.info('orchestrator: backfill + gap scan phase complete');

    if (signal?.aborted) {
      logger.info('orchestrator: aborted before live phase');
      return;
    }

    // Phase 3: live polling. One loop per series, concurrent. Each loop
    // survives transient provider errors and exits cleanly on abort.
    logger.info('orchestrator: entering live phase');
    const liveJobs: Promise<void>[] = [];
    for (const symbol of config.symbols) {
      for (const timeframe of config.timeframes) {
        const key: SeriesKey = {
          providerId,
          symbol,
          timeframe: timeframe.code,
        };
        const job = new LiveIngestJob({
          provider,
          candleRepo,
          stateRepo,
          key,
          timeframe,
          pollIntervalMs: defaultPollIntervalMs(timeframe),
          logger,
        });
        liveJobs.push(job.run(signal));
      }
    }

    await Promise.all(liveJobs);
    logger.info('orchestrator: all live loops exited');
  } finally {
    await provider.close?.();
  }
}
