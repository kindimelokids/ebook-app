// p6-f02-05a AC4-AC5, written first: the running app gets its database at start-up, and the test helper leaves none behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
 * The check is only worth anything if the app's folder was made in `own`: a poll sees it there while the app is starting, so a helper
 * that read `tmpdir()` before `TMPDIR` was set, or ignored it, fails here instead of leaving `own` empty for the wrong reason.
 */
async function assertRefusedAndClean(during: () => void = () => {}): Promise<void> {
  const other = await startTestPg();
  const own = mkdtempSync(join(tmpdir(), 'ebk-'));
  const was = process.env.TMPDIR;
  try {
    const port = Number(new URL(other.url).port);
    process.env.TMPDIR = own;
    let madeInOwn = false;
    const watch = setInterval(() => {
      if (readdirSync(own).some((name) => name.startsWith('ebook-app-pg-'))) madeInOwn = true;
    }, 5);
    const attempt = startApp({ APP_MODE: 'local', LOCAL_PG_PORT: String(port) });
    during();
    try {
      await assert.rejects(attempt, /app exited with \d+[\s\S]*LOCAL_PG_PORT/);
    } finally {
      clearInterval(watch);
    }
    assert.ok(madeInOwn, 'the app\'s temporary folder was never made inside the folder the run gave it: the check below proves nothing');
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

/**
 * A second process that calls the real `startApp` over and over in the machine's shared temporary folder, as another session's test
 * run does: each call makes an `ebook-app-pg-*` folder there and removes it again. Its app is made to fail at once (a missing
 * `--require`, so it never reaches Next's one-server-per-checkout lock and cannot disturb the app the test starts). It prints `cycle`
 * after each start-up. `stop()` lets the current one finish and ends the process.
 */
function neighbour(): { cycles: () => number; stop: () => Promise<void> } {
  const server = new URL('./helpers/server.ts', import.meta.url).href;
  const code = `
    import { startApp } from ${JSON.stringify(server)};
    let ended = false;
    process.stdin.on('end', () => (ended = true)).resume();
    while (!ended) {
      await startApp({ APP_MODE: 'local', NODE_OPTIONS: '--require=/nonexistent/ebook-neighbour.cjs' }).then((a) => a.stop(), () => {});
      console.log('cycle');
    }
  `;
  const env = { ...process.env };
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  let seen = 0;
  child.stdout.on('data', (d) => (seen += String(d).split('cycle').length - 1));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return {
    cycles: () => seen,
    stop: async () => {
      child.stdin.end();
      const patience = setTimeout(() => child.kill('SIGTERM'), 30_000);
      await exited;
      clearTimeout(patience);
    },
  };
}

test('p6-f02-05a AC1: a second process starting and stopping apps in the shared temporary folder meanwhile does not fail the check', { timeout: 250_000 }, async () => {
  const other = neighbour();
  try {
    let before = 0;
    await assertRefusedAndClean(() => (before = other.cycles()));
    // On a loaded machine the refused start can end before the second process prints its first cycle: give it up to 30 s.
    for (let waited = 0; waited < 30_000 && other.cycles() - before < 1; waited += 100) await new Promise((r) => setTimeout(r, 100));
    assert.ok(other.cycles() - before >= 1, 'no start-up of the second process ran (its folder made and removed) while the check ran');
  } finally {
    await other.stop();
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

/**
 * Starts the app (`mode`) with Next run from a new empty folder and given the app's folder, as `next start <appdir>` from elsewhere:
 * it must answer, have its database with the modules set up, and neither the build nor the server may warn about the Edge Runtime.
 */
async function assertStartsFromElsewhere(mode: 'dev' | 'built'): Promise<void> {
  const elsewhere = mkdtempSync(join(tmpdir(), 'ebook-cwd-'));
  try {
    const app = await startApp({ APP_MODE: 'local' }, mode, { cwd: elsewhere });
    try {
      const page = await fetch(`${app.url}/sign-in`, { redirect: 'manual' });
      assert.ok(page.status < 500, `the app answered ${page.status}:\n${app.log()}`);
      const names = await tables(urlOf(app.pgPort));
      for (const t of ['orders_orders', 'metering_usage', 'catalog_tiers', 'policy_refused_topics']) assert.ok(names.includes(t), `${t} missing:\n${app.log()}`);
      assert.doesNotMatch(app.log(), /Edge Runtime/, 'a warning about the Edge Runtime was printed');
    } finally {
      await app.stop();
    }
  } finally {
    rmSync(elsewhere, { recursive: true, force: true });
  }
}

test('p6-f02-05a.m1 AC1, AC4: next dev, run from another folder, starts the database and sets up the modules, with no Edge Runtime warning', { timeout: 200_000 }, async () => {
  await assertStartsFromElsewhere('dev');
});

test('p6-f02-05a.m1 AC1, AC4: next build and next start, run from another folder, start the database and set up the modules, with no Edge Runtime warning', { timeout: 450_000 }, async () => {
  await assertStartsFromElsewhere('built');
});
