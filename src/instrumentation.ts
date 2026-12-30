import { refuseStandInUnlessLocal } from './modules/accounts/index.ts';

type Env = Record<string, string | undefined>;

const DEFAULT_PG_DIR = '.tmp/postgres';
const DEFAULT_PG_PORT = 54329;
const LOCAL_DATABASE = 'ebook';

// Node-only code is in the `else` of `if (process.env.NEXT_RUNTIME === 'edge')` (`databaseUrl`) or after its `return` (`register`): the
// bundler folds that test and leaves the Node code out of the edge build, which then loads no Node module and warns about none (build
// and dev). Not `!== 'edge'`, nor a `throw` in place of the `else`: the bundler keeps the code then, and warns. It is not in a second file
// that only the Node runtime imports, Next's other way, as the worker imports `databaseUrl` from here (p6-f02-05a-order-draft-kept.m1-gathered).

/**
 * The database this process uses: `DATABASE_URL` when set (an empty one is not set), in any mode; else, in local mode, the local Postgres
 * of this checkout (ADR 0002 Decisions 1 and 6), whose address is then put in `DATABASE_URL`; any other mode refuses.
 *
 * The local Postgres is the `embedded-postgres` package, in `LOCAL_PG_DIR`, on `LOCAL_PG_PORT`, kept between runs. `LOCAL_PG_DIR`, the
 * default one or a relative one, is in the app's folder (the one holding `src/`), whatever the working folder. It is a child of this
 * process, so it ends with the process group. A server already answering on the port is reused only when its data is this
 * `LOCAL_PG_DIR`; another checkout's is never used.
 *
 * With `waitMs` (the worker's way) it starts no Postgres and creates no database: it waits up to `waitMs` for the web process to have
 * done both, so the two processes never race to start one, then refuses, naming the port.
 */
export async function databaseUrl(env: Env = process.env, { waitMs }: { waitMs?: number } = {}): Promise<string> {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (env.APP_MODE !== 'local') throw new Error('DATABASE_URL is not set: outside local mode the app needs the address of its database.');
  if (process.env.NEXT_RUNTIME === 'edge') {
    throw new Error('The local Postgres is not started in the edge runtime.');
  } else {
    // Imported by Node itself, not the bundler (as `embedded-postgres` below): it finds its binary by a computed name, which a bundler cannot follow.
    const { existsSync, mkdirSync, realpathSync } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ 'node:fs');
    const { dirname, join, resolve } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ 'node:path');
    const { fileURLToPath } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ 'node:url');
    const { default: pg } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ 'pg');

    // Not `new URL('..', import.meta.url)`: the bundler reads that as an asset to resolve, and a folder is none.
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', env.LOCAL_PG_DIR || DEFAULT_PG_DIR);
    const port = env.LOCAL_PG_PORT ? Number(env.LOCAL_PG_PORT) : DEFAULT_PG_PORT;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`LOCAL_PG_PORT must be a port number, got "${env.LOCAL_PG_PORT}".`);
    const client = (database: string) => new pg.Client({ host: 'localhost', port, user: 'postgres', password: 'postgres', database, connectionTimeoutMillis: 5000 });
    const taken = (why: string) =>
      new Error(`LOCAL_PG_PORT ${port} is answered by a server that is not this checkout's Postgres (${why}). Stop it, or start the app with another LOCAL_PG_PORT.`);
    const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
    // Nothing listens on the port: the one answer that lets this checkout's Postgres start.
    const nothingListens = (e: unknown) => {
      const err = e as { code?: string; errors?: { code?: string }[] };
      return err.code === 'ECONNREFUSED' || (Array.isArray(err.errors) && err.errors.length > 0 && err.errors.every((x) => x.code === 'ECONNREFUSED'));
    };

    if (waitMs !== undefined) {
      // Asks the server whose data it holds first, so another checkout's Postgres is refused at once; then waits while nothing listens,
      // the server is still starting (57P03), or the web process has not yet created the database.
      const starting = (e: unknown) => nothingListens(e) || (e as { code?: string }).code === '57P03';
      const until = Date.now() + waitMs;
      for (;;) {
        const probe = client('postgres');
        let found: string | null = null;
        let ready = false;
        try {
          await probe.connect();
          found = String((await probe.query('show data_directory')).rows[0].data_directory);
          ready = ((await probe.query('select 1 from pg_database where datname = $1', [LOCAL_DATABASE])).rowCount ?? 0) > 0;
        } catch (e) {
          if (!starting(e)) throw taken(e instanceof Error ? e.message : String(e));
        } finally {
          await probe.end().catch(() => {});
        }
        if (found !== null && real(found) !== real(dir)) throw taken(`its data is in ${found}, not ${dir}`);
        if (ready) break;
        if (Date.now() >= until) {
          throw new Error(
            `No database answered on LOCAL_PG_PORT ${port} within ${Math.round(waitMs / 1000)} s: the web process of \`npm run dev\` starts this checkout's Postgres (in ${dir}). Start it with \`npm run dev\`, or set DATABASE_URL.`,
          );
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      env.DATABASE_URL = `postgres://postgres:postgres@localhost:${port}/${LOCAL_DATABASE}`;
      return env.DATABASE_URL;
    }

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
      // Imported only to start one: its exit hook turns any SIGTERM of a process that imported it into exit 143, the ready worker's included
      // (not only a waiting one's), whatever handler that process installs itself.
      const { default: EmbeddedPostgres } = await import(/* turbopackIgnore: true */ /* webpackIgnore: true */ 'embedded-postgres');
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
    env.DATABASE_URL = `postgres://postgres:postgres@localhost:${port}/${LOCAL_DATABASE}`;
    return env.DATABASE_URL;
  }
}

type Setup = { setup: () => Promise<void> };

/**
 * The modules whose `setup()` start-up runs, in this order: the web process (`register`) and the worker (`src/worker/index.ts`) run this
 * one list, so a setup added here runs in both.
 */
export const SETUP_MODULES = ['metering', 'catalog', 'content-policy', 'orders', 'validator', 'library', 'images', 'generation'] as const;

/**
 * The file under `src/modules` of each module of `SETUP_MODULES` for a loader with no `.tsx` support, the worker's (Node itself): its
 * `index.ts`, but `orders`' `server.ts`, the `.tsx`-free entry its index re-exports beside the screens (module-map rule 1), so both
 * processes run one `setup`. `register` loads every index through the bundler instead.
 */
const NATIVE_FILE = (module: (typeof SETUP_MODULES)[number]) => (module === 'orders' ? 'orders/server.ts' : `${module}/index.ts`);

/** Runs each `setup()` of `SETUP_MODULES`, in order, each module loaded by `load` from its file under `src/modules` (after `db.connect`). */
export async function setUpModules(load: (file: string) => Promise<Setup>): Promise<void> {
  for (const module of SETUP_MODULES) await (await load(NATIVE_FILE(module))).setup();
}

/**
 * Runs once when the app starts: it refuses to start with the local sign-in stand-in in any mode but local, then connects the database,
 * creates the tables of every module of `SETUP_MODULES` (in that order), checks that no draft disclaimer wording is in force (a warning
 * in local mode, a refusal to start in any other: `content-policy`'s `guardDraftsAtStart`, which the worker entry calls too) and lets go of its pool.
 *
 * Every module, `db` too, is imported through its `index.ts` by this file, so under Next they are bundled together and share one `db`,
 * the one connected here, and no path depends on the working folder. A route connects and bundles its own copy: nothing here is relied
 * on from a route.
 */
export async function register(): Promise<void> {
  refuseStandInUnlessLocal();
  if (process.env.NEXT_RUNTIME === 'edge') return;
  const url = await databaseUrl();
  const db = await import('./modules/db/index.ts');
  // Written out, one import each, for the bundler to follow; the type makes a module added to `SETUP_MODULES` a compile error here.
  const indexes: Record<(typeof SETUP_MODULES)[number], () => Promise<Setup>> = {
    metering: () => import('./modules/metering/index.ts'),
    catalog: () => import('./modules/catalog/index.ts'),
    'content-policy': () => import('./modules/content-policy/index.ts'),
    orders: () => import('./modules/orders/index.ts'),
    validator: () => import('./modules/validator/index.ts'),
    library: () => import('./modules/library/index.ts'),
    images: () => import('./modules/images/index.ts'),
    generation: () => import('./modules/generation/index.ts'),
  };
  db.connect(url);
  try {
    for (const module of SETUP_MODULES) await (await indexes[module]()).setup();
    await (await import('./modules/content-policy/index.ts')).guardDraftsAtStart({ mode: process.env.APP_MODE, now: Date.now });
  } finally {
    await db.close();
  }
}
