import { refuseStandInUnlessLocal } from './modules/accounts/index.ts';

type Env = Record<string, string | undefined>;

const DEFAULT_PG_DIR = '.tmp/postgres';
const DEFAULT_PG_PORT = 54329;
const LOCAL_DATABASE = 'ebook';

/** Whether an error says that nothing listens on the port: the one answer that lets the local Postgres start. */
const nothingListens = (e: unknown): boolean => {
  const err = e as { code?: string; errors?: { code?: string }[] };
  return err.code === 'ECONNREFUSED' || (Array.isArray(err.errors) && err.errors.length > 0 && err.errors.every((x) => x.code === 'ECONNREFUSED'));
};

/**
 * The local Postgres of this checkout (ADR 0002 Decisions 1 and 6): the `embedded-postgres` package, in `LOCAL_PG_DIR`, on `LOCAL_PG_PORT`,
 * kept between runs. A server already answering on the port is reused only when its data is this `LOCAL_PG_DIR`; another checkout's is never used.
 * The server is a child of this process, so it ends with the process group.
 */
async function startLocalPostgres(env: Env): Promise<string> {
  const { existsSync, mkdirSync, realpathSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const { default: pg } = await import('pg');
  const { default: EmbeddedPostgres } = await import('embedded-postgres');

  const dir = resolve(env.LOCAL_PG_DIR || DEFAULT_PG_DIR);
  const port = env.LOCAL_PG_PORT ? Number(env.LOCAL_PG_PORT) : DEFAULT_PG_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`LOCAL_PG_PORT must be a port number, got "${env.LOCAL_PG_PORT}".`);
  const client = (database: string) => new pg.Client({ host: 'localhost', port, user: 'postgres', password: 'postgres', database, connectionTimeoutMillis: 5000 });
  const taken = (why: string) =>
    new Error(`LOCAL_PG_PORT ${port} is answered by a server that is not this checkout's Postgres (${why}). Stop it, or start the app with another LOCAL_PG_PORT.`);
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));

  let answering: string | null = null;
  const probe = client('postgres');
  try {
    await probe.connect();
    answering = String((await probe.query('show data_directory')).rows[0].data_directory);
  } catch (e) {
    if (!nothingListens(e)) throw taken(e instanceof Error ? e.message : String(e));
  } finally {
    await probe.end().catch(() => {});
  }

  if (answering !== null) {
    if (real(answering) !== real(dir)) throw taken(`its data is in ${answering}, not ${dir}`);
  } else {
    const server = new EmbeddedPostgres({ databaseDir: dir, port, user: 'postgres', password: 'postgres', persistent: true, onLog: () => {} });
    try {
      if (!existsSync(join(dir, 'PG_VERSION'))) {
        mkdirSync(dir, { recursive: true });
        await server.initialise();
      }
      await server.start();
    } catch (e) {
      throw new Error(`The local Postgres did not start in ${dir} on LOCAL_PG_PORT ${port}${e instanceof Error ? `: ${e.message}` : ''}.`);
    }
  }

  const admin = client('postgres');
  await admin.connect();
  try {
    const found = await admin.query('select 1 from pg_database where datname = $1', [LOCAL_DATABASE]);
    if (found.rowCount === 0) await admin.query(`create database ${LOCAL_DATABASE}`);
  } finally {
    await admin.end();
  }
  return `postgres://postgres:postgres@localhost:${port}/${LOCAL_DATABASE}`;
}

/**
 * The database this process uses: `DATABASE_URL` when set (an empty one is not set), in any mode; else, in local mode, the local Postgres
 * started here, whose address is then put in `DATABASE_URL`; any other mode refuses.
 */
export async function databaseUrl(env: Env = process.env): Promise<string> {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (env.APP_MODE !== 'local') throw new Error('DATABASE_URL is not set: outside local mode the app needs the address of its database.');
  env.DATABASE_URL = await startLocalPostgres(env);
  return env.DATABASE_URL;
}

/**
 * Runs once when the app starts: it refuses to start with the local sign-in stand-in in any mode but local, then connects the database,
 * creates the tables of `metering`, `catalog`, `content-policy` and `orders` (in that order) and lets go of its pool. A route connects its
 * own: nothing here is relied on from a route's bundle.
 */
export async function register(): Promise<void> {
  refuseStandInUnlessLocal();
  if (process.env.NEXT_RUNTIME === 'edge') return;
  const url = await databaseUrl();
  const db = await import('./modules/db/index.ts');
  db.connect(url);
  try {
    await (await import('./modules/metering/index.ts')).setup();
    await (await import('./modules/catalog/index.ts')).setup();
    await (await import('./modules/content-policy/index.ts')).setup();
    await (await import('./modules/orders/index.ts')).setup();
  } finally {
    await db.close();
  }
}
