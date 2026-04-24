import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig } from 'vitest/config';

function parseEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    env: parseEnvFile(resolve(process.cwd(), '.env')),
    testTimeout: 15_000,
    // Integration tests share a single Postgres database and TRUNCATE tables in
    // beforeEach. Running test files in parallel causes them to step on each
    // other mid-test. Serialize file execution — it costs ~1s of wall time and
    // eliminates a whole class of flaky failures.
    fileParallelism: false,
  },
});
