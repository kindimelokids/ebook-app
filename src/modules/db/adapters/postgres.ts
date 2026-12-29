import { AsyncLocalStorage } from 'node:async_hooks';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

export type Row = Record<string, unknown>;

export type PostgresDb = {
  query: (sql: string, args?: unknown[]) => Promise<Row[]>;
  tx: <T>(fn: () => Promise<T>) => Promise<T>;
  migrate: (moduleName: string, dir: string) => Promise<void>;
  close: () => Promise<void>;
};

// The one place a Postgres driver is imported (ADR 0006 Decision 1).
export function openPostgres(connectionString: string): PostgresDb {
  const pool = new pg.Pool({ connectionString });
  // A pool error on an idle client must not crash the process; the next query reports the problem.
  pool.on('error', () => {});
  const current = new AsyncLocalStorage<pg.PoolClient>();

  const query = async (sql: string, args: unknown[] = []): Promise<Row[]> => {
    const client = current.getStore();
    const result = await (client ?? pool).query(sql, args);
    return result.rows;
  };

  const tx = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (current.getStore()) return fn();
    const client = await pool.connect();
    try {
      await client.query('begin');
      const value = await current.run(client, fn);
      await client.query('commit');
      return value;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };

  const migrate = async (moduleName: string, dir: string): Promise<void> => {
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    await tx(async () => {
      await query('select pg_advisory_xact_lock(7301)');
      await query('create table if not exists db_migrations (module text not null, file text not null, applied_at timestamptz not null default now(), primary key (module, file))');
      const done = new Set((await query('select file from db_migrations where module = $1', [moduleName])).map((r) => r.file));
      for (const file of files) {
        if (done.has(file)) continue;
        await query(await readFile(join(dir, file), 'utf8'));
        await query('insert into db_migrations (module, file) values ($1, $2)', [moduleName, file]);
      }
    });
  };

  return { query, tx, migrate, close: () => pool.end() };
}
