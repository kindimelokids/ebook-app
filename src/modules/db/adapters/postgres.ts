import { AsyncLocalStorage } from 'node:async_hooks';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

export type Row = Record<string, unknown>;

/** One statement's answer, in `db`'s own type (no driver type leaves this file). */
export type RawResult = { command: string; rowCount: number | null; rows: Row[] };

/**
 * Connections one process's pool may open when it is not told otherwise: the worker's size. Sized from ADR 0002's queue
 * table, not measured under load: the worker's queues have 24 handler slots in all, and each slot may hold one connection
 * for its own `db.tx` while the runner takes one more to settle or heartbeat its job (24 x 2 = 48), plus the runner's
 * supervision. Connections open only when used, so the ceiling costs nothing at rest.
 *
 * The ceiling is per process, and web and worker share one Postgres (ADR 0002 Decision 1): the sum over every process
 * must stay below Postgres's `max_connections` (100 by default, which embedded-postgres keeps) with room for a psql or a
 * migration. 50 + 50 reaches 100, so a web process, which only enqueues and serves pages, connects with its own smaller
 * `poolMax`, for example 20: 50 + 20 leaves 30.
 */
const DEFAULT_POOL_MAX = 50;

export type PostgresDb = {
  query: (sql: string, args?: unknown[]) => Promise<Row[]>;
  raw: (sql: string, args?: unknown[]) => Promise<RawResult[]>;
  tx: <T>(fn: () => Promise<T>) => Promise<T>;
  migrate: (moduleName: string, dir: string) => Promise<void>;
  inTx: () => boolean;
  close: () => Promise<void>;
};

// The one place a Postgres driver is imported (ADR 0006 Decision 1).
export function openPostgres(connectionString: string, { poolMax = DEFAULT_POOL_MAX }: { poolMax?: number } = {}): PostgresDb {
  if (!Number.isInteger(poolMax) || poolMax < 1) throw new Error(`db.connect: poolMax is a whole number of connections, at least 1, not ${String(poolMax)}`);
  const pool = new pg.Pool({ connectionString, max: poolMax });
  // A pool error on an idle client must not crash the process; the next query reports the problem.
  pool.on('error', () => {});
  const current = new AsyncLocalStorage<pg.PoolClient>();

  const query = async (sql: string, args: unknown[] = []): Promise<Row[]> => {
    const client = current.getStore();
    const result = await (client ?? pool).query(sql, args);
    return result.rows;
  };

  // `pool.query` takes a connection of its own and, when a statement fails, closes it rather than hand the next caller
  // a connection left inside a `begin` the text opened. Several statements come back as an array, one result each.
  const raw = async (sql: string, args?: unknown[]): Promise<RawResult[]> => {
    const result = await pool.query(sql, args);
    return (Array.isArray(result) ? result : [result]).map((r) => ({ command: r.command, rowCount: r.rowCount, rows: r.rows }));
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

  return { query, raw, tx, migrate, inTx: () => current.getStore() !== undefined, close: () => pool.end() };
}
