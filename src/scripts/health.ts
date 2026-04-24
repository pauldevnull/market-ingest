import pg from 'pg';

interface SeriesRow {
  provider: string;
  symbol: string;
  timeframe: string;
  candles: string;
  earliest: Date;
  latest: Date;
  backfill_complete: boolean;
  gap_count: string;
}

function formatShortDate(d: Date | null): string {
  if (!d) return '—';
  return d.toISOString().slice(0, 16).replace('T', ' ') + 'Z';
}

function formatCount(n: string): string {
  return Number(n).toLocaleString('en-US');
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Did you `cp .env.example .env`?');
  }

  const pool = new pg.Pool({ connectionString: url });
  try {
    const { rows: series } = await pool.query<SeriesRow>(
      `WITH series AS (
         SELECT c.provider_id, c.symbol, c.timeframe,
                COUNT(*) AS candles,
                MIN(c.open_time) AS earliest,
                MAX(c.open_time) AS latest
         FROM candles c
         GROUP BY c.provider_id, c.symbol, c.timeframe
       ),
       gap_counts AS (
         SELECT provider_id, symbol, timeframe, COUNT(*) AS gap_count
         FROM known_gaps
         GROUP BY provider_id, symbol, timeframe
       )
       SELECT p.name AS provider,
              s.symbol, s.timeframe,
              s.candles::text,
              s.earliest, s.latest,
              COALESCE(i.backfill_complete, FALSE) AS backfill_complete,
              COALESCE(g.gap_count, 0)::text AS gap_count
       FROM series s
       JOIN providers p ON p.id = s.provider_id
       LEFT JOIN ingestion_state i
         ON i.provider_id = s.provider_id AND i.symbol = s.symbol AND i.timeframe = s.timeframe
       LEFT JOIN gap_counts g
         ON g.provider_id = s.provider_id AND g.symbol = s.symbol AND g.timeframe = s.timeframe
       ORDER BY p.name, s.symbol, s.timeframe`,
    );

    const { rows: providers } = await pool.query<{ id: number; name: string }>(
      `SELECT id, name FROM providers ORDER BY id`,
    );

    console.log('market-ingest — data health summary');
    console.log('');

    if (series.length === 0) {
      console.log('No ingested data yet.');
      console.log('');
      console.log(
        `providers: ${providers.map((p) => `${p.name} (id=${p.id.toString()})`).join(', ')}`,
      );
      return;
    }

    const widths = {
      provider: Math.max(8, ...series.map((s) => s.provider.length)),
      symbol: Math.max(6, ...series.map((s) => s.symbol.length)),
      timeframe: Math.max(9, ...series.map((s) => s.timeframe.length)),
      candles: Math.max(7, ...series.map((s) => formatCount(s.candles).length)),
      backfill: 8,
      gaps: Math.max(4, ...series.map((s) => formatCount(s.gap_count).length)),
      latest: 20,
    };

    const header = [
      'provider'.padEnd(widths.provider),
      'symbol'.padEnd(widths.symbol),
      'timeframe'.padEnd(widths.timeframe),
      'candles'.padStart(widths.candles),
      'backfill'.padEnd(widths.backfill),
      'gaps'.padStart(widths.gaps),
      'latest'.padEnd(widths.latest),
    ].join('  ');
    console.log(header);
    console.log('─'.repeat(header.length));

    for (const s of series) {
      console.log(
        [
          s.provider.padEnd(widths.provider),
          s.symbol.padEnd(widths.symbol),
          s.timeframe.padEnd(widths.timeframe),
          formatCount(s.candles).padStart(widths.candles),
          (s.backfill_complete ? 'complete' : 'pending').padEnd(widths.backfill),
          formatCount(s.gap_count).padStart(widths.gaps),
          formatShortDate(s.latest).padEnd(widths.latest),
        ].join('  '),
      );
    }

    console.log('');
    console.log(
      `providers: ${providers.map((p) => `${p.name} (id=${p.id.toString()})`).join(', ')}`,
    );
    try {
      const parsed = new URL(url);
      const db = parsed.pathname.slice(1);
      console.log(`database:  ${parsed.host}/${db}`);
    } catch {
      // malformed DATABASE_URL — skip the footer line rather than crash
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
