import pg from 'pg';

import { parseTimeframe } from '../domain/timeframe.js';
import { createLogger } from '../logging/logger.js';
import { CandleRepository } from '../repositories/candle-repository.js';
import { KnownGapRepository } from '../repositories/known-gap-repository.js';
import { ProviderRepository } from '../repositories/provider-repository.js';

function usage(): never {
  console.error('Usage: npm run gaps -- <SYMBOL> <TIMEFRAME> [PROVIDER]');
  console.error('Example: npm run gaps -- AAPL 1d');
  console.error('         npm run gaps -- AAPL 1d yahoo');
  console.error('');
  console.error('Lists missing candle buckets within the stored range for the given');
  console.error('series. Buckets already in known_gaps are excluded (they were');
  console.error('confirmed missing by the provider). If PROVIDER is omitted, every');
  console.error('provider that has data for this series is scanned.');
  process.exit(2);
}

async function main(): Promise<void> {
  const [, , symbolArg, timeframeArg, providerArg] = process.argv;
  if (!symbolArg || !timeframeArg) usage();

  const symbol = symbolArg.toUpperCase();
  const tf = parseTimeframe(timeframeArg);

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Did you `cp .env.example .env`?');
  }

  const pool = new pg.Pool({ connectionString: url });
  // Silent logger — CandleRepository logs at debug; we don't want that on stdout.
  const logger = createLogger({ nodeEnv: 'test', logLevel: 'fatal' });

  try {
    const providerRepo = new ProviderRepository(pool);
    const candleRepo = new CandleRepository(pool, logger);
    const knownGapRepo = new KnownGapRepository(pool);

    let providerNames: string[];
    if (providerArg) {
      providerNames = [providerArg];
    } else {
      const { rows } = await pool.query<{ name: string }>(
        `SELECT DISTINCT p.name
         FROM candles c
         JOIN providers p ON p.id = c.provider_id
         WHERE c.symbol = $1 AND c.timeframe = $2
         ORDER BY p.name`,
        [symbol, tf.code],
      );
      providerNames = rows.map((r) => r.name);
    }

    if (providerNames.length === 0) {
      console.log(`No stored data for ${symbol} @ ${tf.code}.`);
      return;
    }

    for (const providerName of providerNames) {
      const providerId = await providerRepo.getId(providerName);
      const key = { providerId, symbol, timeframe: tf.code };
      const gaps = await candleRepo.findGaps(key, tf);
      const confirmedCount = await knownGapRepo.count(key);

      console.log(`${symbol} @ ${tf.code}  (provider: ${providerName})`);
      console.log('─'.repeat(60));
      if (gaps.length === 0) {
        console.log('No gaps found within the stored range.');
      } else {
        console.log(`Found ${gaps.length.toString()} gap${gaps.length === 1 ? '' : 's'}:`);
        const shown = gaps.slice(0, 50);
        for (const g of shown) {
          console.log(`  ${g.toISOString()}`);
        }
        if (gaps.length > 50) {
          console.log(`  ... and ${(gaps.length - 50).toString()} more`);
        }
      }
      console.log('');
      console.log(
        `Already in known_gaps: ${confirmedCount.toString()} (excluded from the list above)`,
      );
      console.log('');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  if (err instanceof Error) {
    console.error(err.message);
  } else {
    console.error(err);
  }
  process.exit(1);
});
