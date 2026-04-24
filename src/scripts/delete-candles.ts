import pg from 'pg';

function usage(): never {
  console.error('Usage: npm run delete -- <SYMBOL> <TIMEFRAME> [--yes]');
  console.error('Example: npm run delete -- AAPL 1d --yes');
  console.error('');
  console.error('Deletes candles, ingestion_state, and known_gaps rows for the');
  console.error('given (symbol, timeframe) across ALL providers. Without --yes,');
  console.error('runs as a preview and does not delete.');
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const confirmed = args.includes('--yes');
  const positional = args.filter((a) => !a.startsWith('--'));
  const [symbolArg, timeframeArg] = positional;
  if (!symbolArg || !timeframeArg) usage();

  const symbol = symbolArg.toUpperCase();
  const timeframe = timeframeArg;

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Did you `cp .env.example .env`?');
  }

  const pool = new pg.Pool({ connectionString: url });
  try {
    const { rows: counts } = await pool.query<{ tbl: string; count: string }>(
      `SELECT 'candles' AS tbl, COUNT(*)::text AS count
         FROM candles WHERE symbol = $1 AND timeframe = $2
       UNION ALL
       SELECT 'ingestion_state', COUNT(*)::text
         FROM ingestion_state WHERE symbol = $1 AND timeframe = $2
       UNION ALL
       SELECT 'known_gaps', COUNT(*)::text
         FROM known_gaps WHERE symbol = $1 AND timeframe = $2`,
      [symbol, timeframe],
    );

    const total = counts.reduce((sum, r) => sum + Number(r.count), 0);
    const header = confirmed
      ? `DELETING rows for ${symbol} @ ${timeframe}`
      : `PREVIEW: rows that would be deleted for ${symbol} @ ${timeframe}`;
    console.log(header);
    for (const row of counts) {
      console.log(`  ${row.tbl.padEnd(16)} ${row.count}`);
    }
    console.log('');

    if (total === 0) {
      console.log('Nothing to delete.');
      return;
    }

    if (!confirmed) {
      console.log('Add --yes to actually delete, e.g.');
      console.log(`  npm run delete -- ${symbol} ${timeframe} --yes`);
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM candles WHERE symbol = $1 AND timeframe = $2`, [
        symbol,
        timeframe,
      ]);
      await client.query(`DELETE FROM known_gaps WHERE symbol = $1 AND timeframe = $2`, [
        symbol,
        timeframe,
      ]);
      await client.query(`DELETE FROM ingestion_state WHERE symbol = $1 AND timeframe = $2`, [
        symbol,
        timeframe,
      ]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    console.log('Deleted.');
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
