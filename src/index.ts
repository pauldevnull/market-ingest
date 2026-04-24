import { loadConfig } from './config/index.js';
import { createPool } from './db/pool.js';
import { runOrchestrator } from './ingestion/orchestrator.js';
import { createLogger } from './logging/logger.js';
import { installShutdownHandlers } from './util/shutdown.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const pool = createPool(config);

  const shutdown = new AbortController();
  installShutdownHandlers(logger, shutdown);

  logger.info(
    {
      nodeEnv: config.nodeEnv,
      provider: config.provider,
      symbols: config.symbols,
      timeframes: config.timeframes.map((t) => t.code),
    },
    'market-ingest starting',
  );

  try {
    await runOrchestrator(config, pool, logger, shutdown.signal);
    logger.info('market-ingest: all work complete');
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  if (err instanceof Error) {
    console.error(err.stack ?? err.message);
  } else {
    console.error(err);
  }
  process.exit(1);
});
