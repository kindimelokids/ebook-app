import { openPostgres, type PostgresDb, type RawResult, type Row } from './adapters/postgres.ts';

export type { RawResult, Row };

let open: PostgresDb | null = null;

const connected = (): PostgresDb => {
  if (!open) throw new Error('The database is not connected: call connect(url) at start-up, with DATABASE_URL.');
  return open;
};

/**
 * Opens the one connection pool every module shares. Start-up calls it once, with `DATABASE_URL`. `poolMax` is this
 * process's ceiling of connections (default 50, the worker's): a web process passes less, so that every process together
 * stays below Postgres's `max_connections`.
 */
export function connect(url: string, options: { poolMax?: number } = {}): void {
  if (open) throw new Error('The database is already connected.');
  open = openPostgres(url, options);
}

/** Closes the pool; the next `connect` may open another. */
export async function close(): Promise<void> {
  const db = open;
  open = null;
  await db?.close();
}

/** One statement, its arguments bound, plain rows back. Inside a `tx` it runs in that transaction. */
export const query = (sql: string, args?: unknown[]): Promise<Row[]> => connected().query(sql, args);

/**
 * One result per statement, in order. Always on a pooled connection of its own, never in a `tx`, even when called inside
 * one: the text may carry its own `begin` and `commit`. Without `args` the text may hold several statements. For the job
 * runner's adapter in `jobs` only; every other caller uses `query`.
 */
export const raw = (sql: string, args?: unknown[]): Promise<RawResult[]> => connected().raw(sql, args);

/** All or nothing. A `tx` called inside another joins it: one commit, one rollback (module map rule 9). */
export const tx = <T>(fn: () => Promise<T>): Promise<T> => connected().tx(fn);

/** Whether the caller is inside a `tx` (also one that joined another): a failure there must reach the transaction's owner, which alone can roll back. */
export const inTx = (): boolean => connected().inTx();

/** Runs the `.sql` files of a module's own folder in name order, each once; the module's name keeps its record apart. */
export const migrate = (moduleName: string, dir: string): Promise<void> => connected().migrate(moduleName, dir);
