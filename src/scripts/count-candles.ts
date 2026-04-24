import pg from 'pg';

interface Row {
  provider: string;
  count: string;
  earliest: Date | null;
  latest: Date | null;
  backfill_complete: boolean | null;
  known_gap_count: string;
}

function usage(): never {
  console.error('Usage: npm run count -- <SYMBOL> <TIMEFRAME>');
  console.error('Example: npm run count -- AAPL 1d');
  process.exit(2);
}

async function main(): Promise<void> {
  const [, , symbolArg, timeframeArg] = process.argv;
  if (!symbolArg || !timeframeArg) usage();

  const symbol = symbolArg.toUpperCase();
  const timeframe = timeframeArg;

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Did you `cp .env.example .env`?');
  }

  const pool = new pg.Pool({ connectionString: url });
  try {
    const { rows } = await pool.query<Row>(
      `SELECT
         p.name                                    AS provider,
         COUNT(c.open_time)::text                  AS count,
         MIN(c.open_time)                          AS earliest,
         MAX(c.open_time)                          AS latest,
         BOOL_OR(s.backfill_complete)              AS backfill_complete,
         COALESCE(COUNT(DISTINCT kg.open_time), 0)::text AS known_gap_count
       FROM providers p
       LEFT JOIN candles c
         ON c.provider_id = p.id
        AND c.symbol = $1
        AND c.timeframe = $2
       LEFT JOIN ingestion_state s
         ON s.provider_id = p.id
        AND s.symbol = $1
        AND s.timeframe = $2
       LEFT JOIN known_gaps kg
         ON kg.provider_id = p.id
        AND kg.symbol = $1
        AND kg.timeframe = $2
       GROUP BY p.name
       HAVING COUNT(c.open_time) > 0 OR COUNT(DISTINCT kg.open_time) > 0 OR BOOL_OR(s.backfill_complete) IS NOT NULL
       ORDER BY p.name`,
      [symbol, timeframe],
    );

    if (rows.length === 0) {
      console.log(`No candles stored for ${symbol} @ ${timeframe}.`);
      return;
    }

    console.log(`${symbol} @ ${timeframe}`);
    console.log('─'.repeat(60));
    for (const row of rows) {
      console.log(`provider:          ${row.provider}`);
      console.log(`candles:           ${row.count}`);
      console.log(`earliest:          ${row.earliest?.toISOString() ?? '—'}`);
      console.log(`latest:            ${row.latest?.toISOString() ?? '—'}`);
      console.log(
        `backfill_complete: ${row.backfill_complete === null ? '—' : String(row.backfill_complete)}`,
      );
      console.log(`known_gaps:        ${row.known_gap_count}`);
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
