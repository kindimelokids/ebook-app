// p6-f02-05a AC4, written first: the web process gets its database at start-up (ADR 0002 Decisions 1 and 6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { register, databaseUrl } from '../src/instrumentation.ts';
import { startTestPg } from './helpers/pg.ts';
import { freePort, stopLocalPg } from './helpers/local-pg.ts';

const KEYS = ['APP_MODE', 'DATABASE_URL', 'LOCAL_PG_DIR', 'LOCAL_PG_PORT'] as const;

/** Runs `fn` with these environment variables, the others of the four cleared, and puts the four back after. */
async function withEnv(env: Partial<Record<(typeof KEYS)[number], string>>, fn: () => Promise<void>): Promise<void> {
  const was = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  try {
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, env);
    await fn();
  } finally {
    for (const k of KEYS) {
      if (was[k] === undefined) delete process.env[k];
      else process.env[k] = was[k];
    }
  }
}

async function rows(url: string, sql: string): Promise<Record<string, unknown>[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(sql)).rows;
  } finally {
    await c.end();
  }
}
const tables = async (url: string) => (await rows(url, "select table_name from information_schema.tables where table_schema = 'public' order by 1")).map((r) => String(r.table_name));

test('AC4: in local mode with no DATABASE_URL (or an empty one), start-up starts embedded-postgres on LOCAL_PG_DIR and LOCAL_PG_PORT and sets DATABASE_URL', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-up-'));
  const port = await freePort();
  try {
    await withEnv({ APP_MODE: 'local', DATABASE_URL: '', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: String(port) }, async () => {
      await register();
      const url = process.env.DATABASE_URL ?? '';
      assert.match(url, new RegExp(`:${port}/`));
      assert.ok(existsSync(join(dir, 'PG_VERSION')), 'the data is not in LOCAL_PG_DIR');
      const names = await tables(url);
      for (const t of ['orders_orders', 'metering_usage', 'catalog_tiers', 'policy_refused_topics']) assert.ok(names.includes(t), `${t} missing`);
      assert.ok(!names.some((n) => n.startsWith('billing_')), 'billing was set up: that is p6-f02-11');
    });
  } finally {
    await stopLocalPg(dir);
  }
});

test('AC4, p6-f03-17a AC3, p6-f03-17 AC4: setup() runs for exactly metering, catalog, content-policy, orders, validator, library, images, generation, in that order (the worker runs the same list)', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-up-'));
  try {
    await withEnv({ APP_MODE: 'local', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: String(await freePort()) }, async () => {
      await register();
      const done = await rows(process.env.DATABASE_URL ?? '', 'select module from db_migrations order by applied_at, file');
      const order: string[] = [];
      for (const r of done) if (order[order.length - 1] !== r.module) order.push(String(r.module));
      assert.deepEqual(order, ['metering', 'catalog', 'content-policy', 'orders', 'validator', 'library', 'images', 'generation']);
    });
  } finally {
    await stopLocalPg(dir);
  }
});

test('AC4: a second start-up reuses the Postgres of this LOCAL_PG_DIR, the pool of the first having been closed', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-up-'));
  try {
    await withEnv({ APP_MODE: 'local', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: String(await freePort()) }, async () => {
      await register();
      const first = process.env.DATABASE_URL;
      await register();
      assert.equal(process.env.DATABASE_URL, first);
      // Each of `orders`' two migrations once (p6-f02-17 adds the second: the order accepted locally, its book and job)
      assert.equal((await rows(first ?? '', "select count(*)::int as n from db_migrations where module = 'orders'"))[0].n, 2);
    });
  } finally {
    await stopLocalPg(dir);
  }
});

test('AC4: no route relies on register\'s module state: a second instance of db connects to DATABASE_URL and reads orders_orders', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-up-'));
  try {
    await withEnv({ APP_MODE: 'local', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: String(await freePort()) }, async () => {
      await register();
      const again = '../src/modules/db/index.ts?second-instance'; // as a separately compiled bundle would load it
      const second = (await import(again)) as typeof import('../src/modules/db/index.ts');
      second.connect(process.env.DATABASE_URL ?? '');
      try {
        assert.deepEqual(await second.query('select * from orders_orders'), []);
      } finally {
        await second.close();
      }
    });
  } finally {
    await stopLocalPg(dir);
  }
});

test('AC4: DATABASE_URL, when set, is used in local mode and no embedded Postgres is started', { timeout: 120_000 }, async () => {
  const other = await startTestPg();
  const dir = join(mkdtempSync(join(tmpdir(), 'ebook-up-')), 'never');
  try {
    await withEnv({ APP_MODE: 'local', DATABASE_URL: other.url, LOCAL_PG_DIR: dir }, async () => {
      await register();
      assert.equal(process.env.DATABASE_URL, other.url);
      assert.ok((await tables(other.url)).includes('orders_orders'));
      assert.equal(existsSync(dir), false, 'a local Postgres was started although DATABASE_URL was set');
    });
  } finally {
    await other.stop();
    rmSync(join(dir, '..'), { recursive: true, force: true });
  }
});

test('AC4: a server answering on LOCAL_PG_PORT whose data is in another folder is never used: start-up refuses, naming LOCAL_PG_PORT', { timeout: 120_000 }, async () => {
  const other = await startTestPg();
  const port = new URL(other.url).port;
  const dir = join(mkdtempSync(join(tmpdir(), 'ebook-up-')), 'mine');
  try {
    await withEnv({ APP_MODE: 'local', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: port }, async () => {
      await assert.rejects(async () => register(), /LOCAL_PG_PORT/);
      assert.deepEqual(await tables(other.url), [], 'something was written to the other checkout\'s Postgres');
      assert.equal(process.env.DATABASE_URL, undefined);
    });
  } finally {
    await other.stop();
    rmSync(join(dir, '..'), { recursive: true, force: true });
  }
});

test('AC4: in any other mode, no DATABASE_URL (or an empty one) is a refusal naming DATABASE_URL; a set one is used', async () => {
  for (const env of [{ APP_MODE: 'production' }, { APP_MODE: 'staging', DATABASE_URL: '' }, {}]) {
    await assert.rejects(databaseUrl(env), /DATABASE_URL/, JSON.stringify(env));
  }
  assert.equal(await databaseUrl({ APP_MODE: 'production', DATABASE_URL: 'postgres://u:p@db.example.test/app' }), 'postgres://u:p@db.example.test/app');
});

test('AC4: the stand-in refusal still comes first, before any database is touched', async () => {
  await withEnv({ APP_MODE: 'production', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none' }, async () => {
    await assert.rejects(async () => register(), /stand-in/i);
  });
});

const root = fileURLToPath(new URL('..', import.meta.url));

/** Runs `fn` with `elsewhere`, a new empty folder, as the working folder, and puts the working folder back after. */
async function fromElsewhere(fn: () => Promise<void>): Promise<void> {
  const elsewhere = mkdtempSync(join(tmpdir(), 'ebook-cwd-'));
  const was = process.cwd();
  try {
    process.chdir(elsewhere);
    await fn();
  } finally {
    process.chdir(was);
    rmSync(elsewhere, { recursive: true, force: true });
  }
}

test('p6-f02-05a.m1 AC1: LOCAL_PG_DIR, the default one or a relative one, is in the app\'s folder, whatever the working folder', { timeout: 120_000 }, async () => {
  // A server with another folder's data on the port: the refusal names the folder start-up would have used, and nothing is started.
  const other = await startTestPg();
  const port = new URL(other.url).port;
  try {
    await fromElsewhere(async () => {
      for (const [given, expected] of [[undefined, join(root, '.tmp/postgres')], ['rel/pg', join(root, 'rel/pg')]] as const) {
        const env = { APP_MODE: 'local', LOCAL_PG_PORT: port, ...(given ? { LOCAL_PG_DIR: given } : {}) };
        await assert.rejects(databaseUrl(env), (e: Error) => e.message.includes(`not ${expected})`), `LOCAL_PG_DIR ${given ?? '(unset)'}`);
      }
    });
  } finally {
    await other.stop();
  }
});

test('p6-f02-05a.m1 AC1: start-up finds the modules in the app\'s folder, whatever the working folder', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-up-'));
  try {
    await withEnv({ APP_MODE: 'local', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: String(await freePort()) }, async () => {
      await fromElsewhere(() => register());
      const names = await tables(process.env.DATABASE_URL ?? '');
      for (const t of ['orders_orders', 'metering_usage', 'catalog_tiers', 'policy_refused_topics']) assert.ok(names.includes(t), `${t} missing`);
    });
  } finally {
    await stopLocalPg(dir);
  }
});

test('p6-f02-05a.m1 AC2: start-up reaches every module through its index.ts only, orders included', { timeout: 120_000 }, async () => {
  const instrumentation = new URL('../src/instrumentation.ts', import.meta.url).href;
  const modules = new URL('../src/modules/', import.meta.url).href;
  const reached = new Set<string>();
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const found = nextResolve(specifier, context);
      if (context.parentURL === instrumentation && found.url.startsWith(modules)) reached.add(found.url.slice(modules.length));
      return found;
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'ebook-up-'));
  try {
    await withEnv({ APP_MODE: 'local', LOCAL_PG_DIR: dir, LOCAL_PG_PORT: String(await freePort()) }, () => register());
  } finally {
    hooks.deregister();
    await stopLocalPg(dir);
  }
  assert.ok(reached.has('orders/index.ts'), `orders was not reached through its index.ts: ${[...reached].join(', ')}`);
  assert.deepEqual([...reached].filter((file) => !/^[a-z-]+\/index\.ts$/.test(file)), [], 'start-up imported a module\'s internal file');
});
