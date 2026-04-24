import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

const MIGRATIONS_DIR = resolve(fileURLToPath(import.meta.url), '../../../migrations');

interface AppliedMigration {
  name: string;
  checksum: string;
}

async function loadMigrationFiles(): Promise<string[]> {
  const entries = await readdir(MIGRATIONS_DIR);
  return entries.filter((f) => f.endsWith('.sql')).sort();
}

async function ensureMigrationsTable(client: pg.Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}

async function fetchAppliedMigrations(client: pg.Client): Promise<Map<string, string>> {
  const { rows } = await client.query<AppliedMigration>(
    'SELECT name, checksum FROM schema_migrations',
  );
  return new Map(rows.map((r) => [r.name, r.checksum]));
}

function checksum(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

async function applyMigration(client: pg.Client, file: string, contents: string): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(contents);
    await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
      file,
      checksum(contents),
    ]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await ensureMigrationsTable(client);
    const applied = await fetchAppliedMigrations(client);
    const files = await loadMigrationFiles();

    let appliedCount = 0;
    for (const file of files) {
      const contents = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
      const digest = checksum(contents);
      const prior = applied.get(file);

      if (prior !== undefined) {
        if (prior !== digest) {
          throw new Error(
            `Migration ${file} has changed since it was applied (checksum mismatch). ` +
              'Applied migrations are immutable; create a new migration instead.',
          );
        }
        console.log(`skip  ${file}`);
        continue;
      }

      console.log(`apply ${file}`);
      await applyMigration(client, file, contents);
      appliedCount += 1;
    }

    console.log(
      `migrations up to date (${appliedCount.toString()} applied, ${applied.size.toString()} already present)`,
    );
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
