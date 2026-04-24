import pg from 'pg';

interface CandleRow {
  provider: string;
  open_time: Date;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  trades: number | null;
}

function usage(): never {
  console.error('Usage: npm run recent -- <SYMBOL> <TIMEFRAME> [N]');
  console.error('Example: npm run recent -- AAPL 1d 20');
  console.error('Prints the N most recent candles (default 10, max 1000),');
  console.error('newest first, across all providers.');
  process.exit(2);
}

async function main(): Promise<void> {
  const [, , symbolArg, timeframeArg, limitArg] = process.argv;
  if (!symbolArg || !timeframeArg) usage();

  const symbol = symbolArg.toUpperCase();
  const timeframe = timeframeArg;
  const limit = limitArg ? Number(limitArg) : 10;
  if (!Number.isFinite(limit) || limit < 1 || limit > 1000) {
    console.error('N must be a positive integer between 1 and 1000');
    process.exit(2);
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Did you `cp .env.example .env`?');
  }

  const pool = new pg.Pool({ connectionString: url });
  try {
    const { rows } = await pool.query<CandleRow>(
      `SELECT p.name AS provider,
              c.open_time,
              c.open, c.high, c.low, c.close, c.volume, c.trades
       FROM candles c
       JOIN providers p ON p.id = c.provider_id
       WHERE c.symbol = $1 AND c.timeframe = $2
       ORDER BY c.open_time DESC
       LIMIT $3`,
      [symbol, timeframe, limit],
    );

    if (rows.length === 0) {
      console.log(`No candles for ${symbol} @ ${timeframe}.`);
      return;
    }

    console.log(`${symbol} @ ${timeframe} — latest ${rows.length.toString()} (newest first)`);
    console.log('');
    const header = [
      'provider'.padEnd(8),
      'open_time'.padEnd(20),
      'open'.padStart(12),
      'high'.padStart(12),
      'low'.padStart(12),
      'close'.padStart(12),
      'volume'.padStart(16),
      'trades'.padStart(8),
    ].join('  ');
    console.log(header);
    console.log('─'.repeat(header.length));
    for (const row of rows) {
      const openTime = row.open_time.toISOString().replace('T', ' ').replace('.000Z', 'Z');
      console.log(
        [
          row.provider.padEnd(8),
          openTime.padEnd(20),
          row.open.padStart(12),
          row.high.padStart(12),
          row.low.padStart(12),
          row.close.padStart(12),
          row.volume.padStart(16),
          (row.trades === null ? '—' : row.trades.toString()).padStart(8),
        ].join('  '),
      );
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
