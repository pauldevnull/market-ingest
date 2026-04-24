import pg from 'pg';

import type { Config } from '../config/index.js';

export function createPool(config: Config): pg.Pool {
  return new pg.Pool({ connectionString: config.databaseUrl });
}
