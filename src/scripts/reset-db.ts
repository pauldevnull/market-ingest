import pg from 'pg';

function usage(): never {
  console.error('Usage: npm run reset-db -- --yes');
  console.error('');
  console.error('TRUNCATEs candles, ingestion_state, and known_gaps — removes');
  console.error('ALL ingested data. Schema and provider seeds remain; run');
  console.error('`npm run dev` afterward to re-ingest. Without --yes, runs as');
  console.error('a preview.');
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const confirmed = args.includes('--yes');
  const wantsHelp = args.includes('--help') || args.includes('-h');
  if (wantsHelp) usage();

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Did you `cp .env.example .env`?');
  }

  const pool = new pg.Pool({ connectionString: url });
  try {
    const { rows: counts } = await pool.query<{ tbl: string; count: string }>(
      `SELECT 'candles' AS tbl, COUNT(*)::text AS count FROM candles
       UNION ALL
       SELECT 'ingestion_state', COUNT(*)::text FROM ingestion_state
       UNION ALL
       SELECT 'known_gaps', COUNT(*)::text FROM known_gaps`,
    );

    const total = counts.reduce((sum, r) => sum + Number(r.count), 0);
    console.log(confirmed ? 'RESETTING DB' : 'PREVIEW (not resetting)');
    for (const row of counts) {
      console.log(`  ${row.tbl.padEnd(16)} ${row.count} rows`);
    }
    console.log('');

    if (total === 0) {
      console.log('Nothing to clear — the data tables are already empty.');
      return;
    }

    if (!confirmed) {
      console.log('Add --yes to actually reset:');
      console.log('  npm run reset-db -- --yes');
      return;
    }

    await pool.query('TRUNCATE candles, ingestion_state, known_gaps');
    console.log('Done. Schema and provider seeds remain; run `npm run dev` to re-ingest.');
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
