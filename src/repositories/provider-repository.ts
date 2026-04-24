import type { Pool, PoolClient } from 'pg';

type Queryable = Pool | PoolClient;

export class ProviderRepository {
  constructor(private readonly db: Queryable) {}

  /**
   * Returns the DB id of the named provider. Throws if not registered — the
   * provider seed migration (0003) is the single source of truth for what
   * provider names are recognized, so missing rows here means migrations were
   * not applied.
   */
  async getId(name: string): Promise<number> {
    const { rows } = await this.db.query<{ id: number }>(
      `SELECT id FROM providers WHERE name = $1`,
      [name],
    );
    const row = rows[0];
    if (!row) {
      throw new Error(
        `Provider "${name}" is not registered in the database. Run \`npm run migrate\`.`,
      );
    }
    return row.id;
  }
}
