import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { startTestPg, testPgRunDir, type TestPg } from './helpers/pg.ts';

// p6-f02-shared-test-postgres: one embedded Postgres cluster per run, one database per `startTestPg` call.

const PG_HELPER = join(import.meta.dirname, 'helpers', 'pg.ts');
const made: string[] = [];
const started: ChildProcess[] = [];

const run = async <T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
};
const one = (url: string, sql: string) => run(url, async (c) => (await c.query(sql)).rows);
const hostPort = (url: string) => new URL(url).host;
const dbName = (url: string) => new URL(url).pathname.slice(1);

after(() => {
  for (const child of started) if (child.exitCode === null && child.pid) try { process.kill(child.pid); } catch { /* gone */ }
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// ---- AC1, AC2, AC4: callers of one run -------------------------------------------------------------------------------

let a: TestPg;
let b: TestPg;
before(async () => {
  [a, b] = await Promise.all([startTestPg(), startTestPg()]);
});
after(async () => {
  await a.stop();
  await b.stop();
});

test('AC4: startTestPg still answers { url, stop } and nothing else', () => {
  const shape: { url: string; stop: () => Promise<void> } = a;
  assert.deepEqual(Object.keys(shape).sort(), ['stop', 'url']);
  assert.match(a.url, /^postgres:\/\/postgres:postgres@localhost:\d+\/\w+$/);
});

test('AC1: two callers of one run share one server and get a database each', async () => {
  assert.equal(hostPort(a.url), hostPort(b.url));
  assert.notEqual(dbName(a.url), dbName(b.url));
  assert.equal((await one(a.url, 'select current_database() as d'))[0].d, dbName(a.url));
  assert.equal((await one(b.url, 'select current_database() as d'))[0].d, dbName(b.url));
});

test('AC2: a row written by one caller is not seen by the other', async () => {
  await one(a.url, 'create table seen (n int)');
  await one(a.url, 'insert into seen values (1)');
  await one(b.url, 'create table seen (n int)');
  assert.equal((await one(a.url, 'select count(*)::int as n from seen'))[0].n, 1);
  assert.equal((await one(b.url, 'select count(*)::int as n from seen'))[0].n, 0);
});

test('AC2: dropping or changing a table in one leaves the other unchanged', async () => {
  await one(a.url, 'create table kept (n int)');
  await one(b.url, 'create table kept (n int, extra text)');
  await one(a.url, 'alter table kept add column more text');
  await one(a.url, 'drop table kept');
  const columns = await one(b.url, `select column_name from information_schema.columns where table_name = 'kept' order by 1`);
  assert.deepEqual(columns.map((r) => r.column_name), ['extra', 'n']);
});

test('AC2: stop() drops only the stopper\'s database', async () => {
  const x = await startTestPg();
  const y = await startTestPg();
  const names = () => one(b.url, 'select datname from pg_database').then((rows) => rows.map((r) => r.datname));
  assert.ok((await names()).includes(dbName(x.url)));
  await one(y.url, 'create table survivor (n int)');
  await x.stop();
  const left = await names();
  assert.ok(!left.includes(dbName(x.url)), 'the stopped database is still there');
  assert.ok(left.includes(dbName(y.url)) && left.includes(dbName(a.url)) && left.includes(dbName(b.url)));
  assert.deepEqual(await one(y.url, 'select count(*)::int as n from survivor'), [{ n: 0 }]);
  await y.stop();
});

test('AC2: stop() drops the database even while a connection of the caller is still open', async () => {
  const x = await startTestPg();
  const open = new pg.Client({ connectionString: x.url });
  open.on('error', () => {});
  await open.connect();
  await x.stop();
  await assert.rejects(one(x.url, 'select 1'));
  await open.end().catch(() => {});
});

test('AC2: stop() twice is harmless', async () => {
  const x = await startTestPg();
  await x.stop();
  await x.stop();
});

// ---- AC1, AC3: a whole run, in its own runner process ----------------------------------------------------------------

type Out = { key: string; url: string; pid: number; postmaster: number; clustersSeen: number };

const FIXTURE = `
import { test } from 'node:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
const { startTestPg, testPgRunDir } = await import(process.env.FIXTURE_HELPER);
const dir = process.env.FIXTURE_DIR;
const peers = Number(process.env.FIXTURE_PEERS);
const clusters = (runDir) => execFileSync('ps', ['-axo', 'command']).toString().split('\\n')
  .filter((l) => /postgres -D /.test(l) && l.includes(join(runDir, 'data')) && !l.includes('postgres:')).length;
test(process.env.FIXTURE_NAME, async () => {
  const one = await startTestPg();
  const two = await startTestPg();
  if (new URL(one.url).pathname === new URL(two.url).pathname) throw new Error('two callers, one database');
  const runDir = testPgRunDir();
  const postmaster = Number(readFileSync(join(runDir, 'data', 'postmaster.pid'), 'utf8').split('\\n')[0]);
  writeFileSync(join(dir, process.env.FIXTURE_NAME + '.part'), '');
  const deadline = Date.now() + 30000;
  while (readdirSync(dir).filter((f) => f.endsWith('.part')).length < peers && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const out = { key: process.env.EBOOK_TEST_PG_RUN, url: one.url, pid: process.pid, postmaster, clustersSeen: clusters(runDir) };
  writeFileSync(join(dir, process.env.FIXTURE_NAME + '.json'), JSON.stringify(out));
  if (process.env.FIXTURE_MODE === 'hang') await new Promise(() => {});
  if (process.env.FIXTURE_MODE === 'fail') throw new Error('this test fails on purpose');
});
`;

const cleanEnv = (extra: Record<string, string>) => {
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  delete env.EBOOK_TEST_PG_RUN;
  delete env.NODE_TEST_CONTEXT;
  return env;
};

const waitFor = async (what: string, ok: () => boolean, ms = 40000) => {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

const processLines = () => execFileSync('ps', ['-axo', 'pid,command']).toString().split('\n');
const segments = () => execFileSync('ipcs', ['-m', '-p']).toString().split('\n');

/** A runner process with two fixture test files that start in parallel; `mode` is what each does at its end. */
async function startRun(mode: 'pass' | 'fail' | 'hang') {
  const dir = mkdtempSync(join(tmpdir(), 'pg-shared-fixture-'));
  made.push(dir);
  const files = ['one', 'two'].map((name) => {
    const file = join(dir, `${name}.test.mjs`);
    writeFileSync(file, `process.env.FIXTURE_NAME = ${JSON.stringify(name)};\n${FIXTURE}`);
    return file;
  });
  const runner = spawn(process.execPath, ['--test', ...files], {
    stdio: 'ignore',
    env: cleanEnv({ FIXTURE_HELPER: pathToFileURL(PG_HELPER).href, FIXTURE_DIR: dir, FIXTURE_PEERS: '2', FIXTURE_MODE: mode }),
  });
  started.push(runner);
  const exited = new Promise<number | null>((resolve) => runner.on('exit', (code) => resolve(code)));
  await waitFor('both fixture files to report', () => ['one', 'two'].every((n) => existsSync(join(dir, `${n}.json`))));
  const outs = ['one', 'two'].map((n) => JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8')) as Out);
  return { runner, exited, outs };
}

async function assertNothingLeft(out: Out) {
  const runDir = join(tmpdir(), `ebook-pg-run-${out.key}`);
  await waitFor(`the run's Postgres to be gone (${runDir})`, () => !processLines().some((l) => l.includes(runDir)));
  await waitFor('the run folder to be gone', () => !existsSync(runDir));
  assert.ok(!readdirSync(tmpdir()).includes(`ebook-pg-run-${out.key}`));
  assert.ok(!segments().some((l) => new RegExp(`\\s${out.postmaster}\\s`).test(l)), `a shared memory segment of postmaster ${out.postmaster} is left`);
}

test('AC1, AC3: files of one run started together share one cluster, and it is gone when the run ends', { timeout: 120000 }, async () => {
  const { exited, outs } = await startRun('pass');
  assert.equal(outs[0].key, outs[1].key, 'one run, one key');
  assert.equal(outs[0].postmaster, outs[1].postmaster, 'one run, one postmaster');
  assert.equal(hostPort(outs[0].url), hostPort(outs[1].url));
  assert.notEqual(dbName(outs[0].url), dbName(outs[1].url));
  assert.deepEqual(outs.map((o) => o.clustersSeen), [1, 1]);
  assert.equal(await exited, 0);
  await assertNothingLeft(outs[0]);
});

test('AC3: nothing of the run is left after a failed test', { timeout: 120000 }, async () => {
  const { exited, outs } = await startRun('fail');
  assert.notEqual(await exited, 0);
  await assertNothingLeft(outs[0]);
});

test('AC3: nothing of the run is left after SIGINT to the runner', { timeout: 120000 }, async () => {
  const { runner, exited, outs } = await startRun('hang');
  assert.ok(existsSync(join(tmpdir(), `ebook-pg-run-${outs[0].key}`)), 'the cluster is up while the run goes on');
  runner.kill('SIGINT');
  await exited;
  await assertNothingLeft(outs[0]);
  for (const o of outs) if (processLines().some((l) => l.trim().startsWith(`${o.pid} `))) process.kill(o.pid);
});

test('the run folder of this very run is the helper\'s answer, and it is ours', () => {
  assert.equal(testPgRunDir(), join(tmpdir(), `ebook-pg-run-${process.env.EBOOK_TEST_PG_RUN}`));
});
