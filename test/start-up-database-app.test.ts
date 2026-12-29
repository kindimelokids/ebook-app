// p6-f02-05a AC4-AC5, written first: the running app gets its database at start-up, and the test helper leaves none behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startApp } from './helpers/server.ts';
import { startTestPg } from './helpers/pg.ts';

const urlOf = (port: number) => `postgres://postgres:postgres@localhost:${port}/ebook`;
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
const listening = (port: number) => rows(urlOf(port), 'select 1').then(() => true, () => false);

test('AC4: the app started in local mode has its database at start-up, the four modules set up, in its own temporary folder', { timeout: 150_000 }, async () => {
  const app = await startApp();
  try {
    assert.ok(existsSync(app.pgDir), 'startApp gave the app no LOCAL_PG_DIR');
    const names = await tables(urlOf(app.pgPort));
    for (const t of ['orders_orders', 'metering_usage', 'catalog_tiers', 'policy_refused_topics']) assert.ok(names.includes(t), `${t} missing`);
  } finally {
    await app.stop();
  }
  assert.equal(existsSync(app.pgDir), false, 'stop() left the temporary LOCAL_PG_DIR');
  assert.equal(await listening(app.pgPort), false, 'the Postgres outlived stop()');
});

test('AC5: a DATABASE_URL in the developer\'s shell is never reached: the app writes nothing to it', { timeout: 150_000 }, async () => {
  const throwaway = await startTestPg();
  const was = process.env.DATABASE_URL;
  process.env.DATABASE_URL = throwaway.url;
  let app;
  try {
    app = await startApp();
    assert.ok((await tables(urlOf(app.pgPort))).includes('orders_orders'), 'the app did not use its own database');
    assert.deepEqual(await tables(throwaway.url), [], 'the app wrote to the Postgres of the shell\'s DATABASE_URL');
  } finally {
    if (was === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = was;
    await app?.stop();
    await throwaway.stop();
  }
});

/**
 * Starts the app on a LOCAL_PG_PORT where a server holds another folder's data: it must not start, and must leave no temporary folder.
 * The app makes its folder in `tmpdir()`, which is shared with every other session on the machine, so the attempt runs with `TMPDIR`
 * pointing at a folder only this call uses: what it holds afterwards is what this app left, whatever other sessions create or remove
 * in the shared one. `during` runs while the app tries to start.
 */
async function assertRefusedAndClean(during: () => void = () => {}): Promise<void> {
  const other = await startTestPg();
  const own = mkdtempSync(join(tmpdir(), 'ebk-'));
  const was = process.env.TMPDIR;
  try {
    const port = Number(new URL(other.url).port);
    process.env.TMPDIR = own;
    const attempt = startApp({ APP_MODE: 'local', LOCAL_PG_PORT: String(port) });
    during();
    await assert.rejects(attempt, /app exited with \d+[\s\S]*LOCAL_PG_PORT/);
    assert.deepEqual(await tables(other.url), []);
    assert.deepEqual(readdirSync(own), [], 'the app that did not start left its temporary folder');
  } finally {
    if (was === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = was;
    rmSync(own, { recursive: true, force: true });
    await other.stop();
  }
}

test('AC4: a server on LOCAL_PG_PORT with another folder\'s data stops the app from starting, and its temporary folder is removed', { timeout: 150_000 }, async () => {
  await assertRefusedAndClean();
});

test('p6-f02-05a AC1: another session\'s ebook-app-pg-* folders appearing meanwhile do not fail the check', { timeout: 150_000 }, async () => {
  const foreign = join(tmpdir(), `ebook-app-pg-foreign-${process.pid}`);
  try {
    await assertRefusedAndClean(() => mkdirSync(foreign));
  } finally {
    rmSync(foreign, { recursive: true, force: true });
  }
});

test('AC5: an app a test never stopped has its temporary folder removed and its Postgres ended when the test process ends', { timeout: 200_000 }, async () => {
  const probe = fileURLToPath(new URL('./helpers/leak-probe.ts', import.meta.url));
  const run = spawnSync(process.execPath, [probe], { encoding: 'utf8', timeout: 150_000 });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  const dir = /pgdir (.+)/.exec(run.stdout)?.[1];
  const port = Number(/pgport (\d+)/.exec(run.stdout)?.[1]);
  assert.ok(dir && port > 0, run.stdout);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(existsSync(dir), false, 'the temporary LOCAL_PG_DIR was left');
  assert.equal(await listening(port), false, 'the Postgres outlived the test process');
});
