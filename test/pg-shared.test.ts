import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { startTestPg, testPgRunDir, type TestPg } from './helpers/pg.ts';
import * as helper from './helpers/pg.ts';

// p6-f02-shared-test-postgres: one embedded Postgres cluster per run, one database per `startTestPg` call.

/** No test of this file may hang a run: a regression fails at the timeout instead. */
const T = { timeout: 60_000 };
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

test('AC4: startTestPg still answers { url, stop } and nothing else', T, () => {
  const shape: { url: string; stop: () => Promise<void> } = a;
  assert.deepEqual(Object.keys(shape).sort(), ['stop', 'url']);
  assert.match(a.url, /^postgres:\/\/postgres:postgres@localhost:\d+\/\w+$/);
});

test('AC1: two callers of one run share one server and get a database each', T, async () => {
  assert.equal(hostPort(a.url), hostPort(b.url));
  assert.notEqual(dbName(a.url), dbName(b.url));
  assert.equal((await one(a.url, 'select current_database() as d'))[0].d, dbName(a.url));
  assert.equal((await one(b.url, 'select current_database() as d'))[0].d, dbName(b.url));
});

test('AC2: a row written by one caller is not seen by the other', T, async () => {
  await one(a.url, 'create table seen (n int)');
  await one(a.url, 'insert into seen values (1)');
  await one(b.url, 'create table seen (n int)');
  assert.equal((await one(a.url, 'select count(*)::int as n from seen'))[0].n, 1);
  assert.equal((await one(b.url, 'select count(*)::int as n from seen'))[0].n, 0);
});

test('AC2: dropping or changing a table in one leaves the other unchanged', T, async () => {
  await one(a.url, 'create table kept (n int)');
  await one(b.url, 'create table kept (n int, extra text)');
  await one(a.url, 'alter table kept add column more text');
  await one(a.url, 'drop table kept');
  const columns = await one(b.url, `select column_name from information_schema.columns where table_name = 'kept' order by 1`);
  assert.deepEqual(columns.map((r) => r.column_name), ['extra', 'n']);
});

test('AC2: stop() drops only the stopper\'s database', T, async () => {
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

test('AC2: stop() drops the database even while a connection of the caller is still open', T, async () => {
  const x = await startTestPg();
  const open = new pg.Client({ connectionString: x.url });
  open.on('error', () => {});
  try {
    await open.connect();
    await x.stop();
    await assert.rejects(one(x.url, 'select 1'));
  } finally {
    await open.end().catch(() => {});
  }
});

test('AC2: stop() twice is harmless', T, async () => {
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
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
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

// ---- round 1 of the review: a runner that dies early, a failed start, a signal to the owner -------------------------------

const ORPHAN = `
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { startTestPg } = await import(process.env.FIXTURE_HELPER);
const dir = process.env.FIXTURE_DIR;
// This file reports to its runner over stdout. Once the runner is killed a report fails (EPIPE), and that error, unhandled,
// would end the file whenever its second test waits for the event loop, before it wrote what startTestPg answered.
process.stdout.on('error', () => {});
test('first', async () => {
  writeFileSync(join(dir, 'ready'), JSON.stringify({ runner: process.ppid, pid: process.pid }));
  const deadline = Date.now() + 20000;
  while (process.ppid !== 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
});
test('second', async () => {
  try {
    const one = await startTestPg();
    writeFileSync(join(dir, 'result'), JSON.stringify({ url: one.url }));
  } catch (e) {
    writeFileSync(join(dir, 'result'), JSON.stringify({ error: String(e.message) }));
  }
});
`;

const CHILD = `
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
const { startTestPg, testPgRunDir } = await import(process.env.FIXTURE_HELPER);
// 'dying': the run is keyed by a process of its own, which this child ends as soon as the helper has started an owner.
const runner = process.env.CHILD_MODE === 'dying' ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }) : null;
if (runner) process.env.EBOOK_TEST_PG_RUN = 'p' + runner.pid;
// 'peer': a caller of a run that another process started, keyed by the process the test names.
if (process.env.PEER_RUN) process.env.EBOOK_TEST_PG_RUN = process.env.PEER_RUN;
const runDir = testPgRunDir();
const say = (o) => console.log(JSON.stringify({ runDir, ...o }));
const owners = new Set();
let watcher;
let staleWatcher;
let staleGoneMs;
if (runner) {
  watcher = setInterval(() => {
    try {
      owners.add(readFileSync(join(runDir, 'lock', 'pid'), 'utf8'));
      runner.kill('SIGTERM');
    } catch { /* no owner yet */ }
  }, 5);
}
const began = Date.now();
if (process.env.CHILD_MODE === 'fail') {
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'data'), 'a file where the data folder goes');
}
if (process.env.CHILD_MODE === 'stale') {
  mkdirSync(join(runDir, 'lock'), { recursive: true });
  writeFileSync(join(runDir, 'lock', 'error'), 'stale: left by a run of long ago');
  // When the stale file is gone, measured from here: the helper's first decision, which does not wait for a cluster to start.
  const staleSince = Date.now();
  staleWatcher = setInterval(() => {
    if (staleGoneMs === undefined && !existsSync(join(runDir, 'lock', 'error'))) staleGoneMs = Date.now() - staleSince;
  }, 5);
}
try {
  const one = await startTestPg();
  say({ url: one.url, owner: JSON.parse(readFileSync(join(runDir, 'cluster.json'), 'utf8')).owner, ms: Date.now() - began, staleGoneMs });
} catch (e) {
  say({ error: String(e.message), left: existsSync(runDir), owners: owners.size, ms: Date.now() - began });
}
clearInterval(watcher);
clearInterval(staleWatcher);
runner?.kill('SIGTERM');
if (process.env.CHILD_MODE === 'serve') setInterval(() => {}, 1000);
`;

type Said = { runDir: string; url?: string; owner?: number; error?: string; left?: boolean; owners?: number; ms?: number; staleGoneMs?: number };

/** A bare `node` process (its own run, keyed by its own pid) that does what `mode` says and prints one line. */
async function child(mode: 'fail' | 'stale' | 'serve' | 'dying' | 'peer', extraEnv: Record<string, string> = {}) {
  const proc = spawn(process.execPath, ['--input-type=module', '-e', CHILD], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: cleanEnv({ FIXTURE_HELPER: pathToFileURL(PG_HELPER).href, CHILD_MODE: mode, ...extraEnv }),
  });
  started.push(proc);
  let text = '';
  proc.stdout!.on('data', (d) => (text += d));
  const exited = new Promise<void>((resolve) => proc.on('exit', () => resolve()));
  await waitFor('the child to answer', () => text.includes('\n'), 60000);
  return { proc, exited, said: JSON.parse(text.trim()) as Said };
}

/** The JSON in `file`, or undefined until the file is there whole: a writer creates the file before it writes its text. */
const whole = (file: string): any => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const gone = async (runDir: string) => {
  await waitFor(`${runDir} to have no process`, () => !processLines().some((l) => l.includes(runDir)));
  await waitFor(`${runDir} to be removed`, () => !existsSync(runDir));
};

test('High 1: a file whose runner was SIGKILLed before its first startTestPg starts and joins no cluster', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-shared-orphan-'));
  made.push(dir);
  const file = join(dir, 'orphan.test.mjs');
  writeFileSync(file, ORPHAN);
  const p1 = join(tmpdir(), 'ebook-pg-run-p1');
  const p1Before = existsSync(p1);
  const runner = spawn(process.execPath, ['--test', file], {
    stdio: 'ignore',
    env: cleanEnv({ FIXTURE_HELPER: pathToFileURL(PG_HELPER).href, FIXTURE_DIR: dir }),
  });
  started.push(runner);
  const exited = new Promise<void>((resolve) => runner.on('exit', () => resolve()));
  let orphan = 0;
  const owners: string[] = [];
  try {
    await waitFor('the first test to start', () => whole(join(dir, 'ready')) !== undefined);
    orphan = whole(join(dir, 'ready')).pid;
    runner.kill('SIGKILL');
    await exited;
    await waitFor('the orphaned second test to answer', () => whole(join(dir, 'result')) !== undefined);
    const result = whole(join(dir, 'result'));
    for (const d of [p1, join(tmpdir(), `ebook-pg-run-p${runner.pid}`)]) {
      const owner = (() => {
        try {
          return JSON.parse(readFileSync(join(d, 'cluster.json'), 'utf8')).owner as number;
        } catch {
          return 0;
        }
      })();
      if (owner && !(d === p1 && p1Before)) owners.push(`${d} (owner ${owner})`);
      if (owner && !(d === p1 && p1Before)) process.kill(owner, 'SIGTERM');
    }
    assert.equal(result.url, undefined, `the orphan was given a database: ${result.url}`);
    assert.match(result.error, /runner/);
    assert.deepEqual(owners, [], 'a cluster was started or joined for a run whose runner is gone');
    assert.ok(!existsSync(join(tmpdir(), `ebook-pg-run-p${runner.pid}`)));
    assert.ok(p1Before || !existsSync(p1));
    assert.ok(!processLines().some((l) => l.includes('--run-owner') && (l.includes('ebook-pg-run-p1 ') || l.includes(`ebook-pg-run-p${runner.pid} `))));
  } finally {
    if (orphan) try { process.kill(orphan); } catch { /* gone */ }
  }
});

/**
 * The runner's parent in High 1 (flake): it starts `node --test <orphan>`, SIGKILLs the runner once the orphan's first test
 * has begun, and then keeps its own event loop from turning until the orphan has answered (30 s at most). A dead child is
 * reaped only on its parent's event loop, so the runner stays dead and not reaped, a zombie, all that time: what a loaded
 * machine does when the parent is slow to run. `held` says whether the runner was still a zombie when the orphan answered.
 */
const HOLDER = `
const { spawn } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = process.env.FIXTURE_DIR;
const runner = spawn(process.execPath, ['--test', join(dir, 'orphan.test.mjs')], { stdio: 'ignore' });
writeFileSync(join(dir, 'runner'), String(runner.pid));
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const poll = setInterval(() => {
  if (!existsSync(join(dir, 'ready'))) return;
  clearInterval(poll);
  runner.kill('SIGKILL');
  const deadline = Date.now() + 30000;
  while (!existsSync(join(dir, 'result')) && Date.now() < deadline) sleep(20);
  let zombie = true;
  try { process.kill(runner.pid, 0); } catch { zombie = false; }
  writeFileSync(join(dir, 'held'), JSON.stringify({ zombie }));
}, 20);
`;

test('High 1 (flake): a file whose runner is dead but not yet reaped answers "runner is gone" and starts no owner', { timeout: 120000 }, async () => {
  // bug-pg-shared-orphan-runner-flake: under load the test process reaped the SIGKILLed runner late. A dead runner that is
  // not reaped still answers kill(pid, 0), so the orphan's startTestPg took it for alive, started an owner and slept; the
  // orphan's stdout, a pipe to the dead runner, failed meanwhile and the orphan died before it answered.
  const dir = mkdtempSync(join(tmpdir(), 'pg-shared-orphan-'));
  made.push(dir);
  writeFileSync(join(dir, 'orphan.test.mjs'), ORPHAN);
  const holder = spawn(process.execPath, ['-e', HOLDER], {
    stdio: 'ignore',
    env: cleanEnv({ FIXTURE_HELPER: pathToFileURL(PG_HELPER).href, FIXTURE_DIR: dir }),
  });
  started.push(holder);
  const exited = new Promise<void>((resolve) => holder.on('exit', () => resolve()));
  let orphan = 0;
  try {
    await waitFor('the first test to start', () => whole(join(dir, 'ready')) !== undefined);
    orphan = whole(join(dir, 'ready')).pid;
    const runner = Number(readFileSync(join(dir, 'runner'), 'utf8'));
    const runDir = join(tmpdir(), `ebook-pg-run-p${runner}`);
    await waitFor('the orphaned second test to answer', () => whole(join(dir, 'result')) !== undefined);
    const result = whole(join(dir, 'result'));
    // Looked at before the holder lets the runner be reaped: an owner started for the dead runner is still there now.
    const folderMade = existsSync(runDir);
    await waitFor('the holder to note the runner', () => whole(join(dir, 'held')) !== undefined);
    assert.deepEqual(whole(join(dir, 'held')), { zombie: true }, 'the runner was reaped before the orphan answered: the staging did not stage a zombie');
    await exited;
    assert.equal(result.url, undefined, `the orphan was given a database: ${result.url}`);
    assert.match(result.error, /runner/);
    assert.equal(folderMade, false, `a run folder was made, and an owner started, for a runner that was dead: ${runDir}`);
    await gone(runDir);
  } finally {
    if (orphan) try { process.kill(orphan); } catch { /* gone */ }
  }
});

/**
 * A test file's child, as the next test stages it: started by the "file" with the file's environment, the run's key and
 * `NODE_TEST_CONTEXT` included, it loads the helper while the file is its parent, then waits until the file has exited
 * and only then calls startTestPg. The file exits once the child has loaded the helper (`loaded`, which notes the child's
 * parent at that moment).
 */
const GRANDCHILD = `
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.env.FIXTURE_DIR;
const { startTestPg } = await import(process.env.FIXTURE_HELPER);
const file = process.ppid;
writeFileSync(join(dir, 'loaded.tmp'), JSON.stringify({ parent: file }));
renameSync(join(dir, 'loaded.tmp'), join(dir, 'loaded'));
while (process.ppid === file) await new Promise((r) => setTimeout(r, 20));
let answer;
try {
  answer = { url: (await startTestPg()).url };
} catch (e) {
  answer = { error: String(e.message) };
}
writeFileSync(join(dir, 'result.tmp'), JSON.stringify(answer));
renameSync(join(dir, 'result.tmp'), join(dir, 'result'));
`;
const FILE_OF_GRANDCHILD = `
const { spawn } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = process.env.FIXTURE_DIR;
const child = spawn(process.execPath, ['--input-type=module', '-e', process.env.GRANDCHILD], { stdio: 'ignore' });
writeFileSync(join(dir, 'file'), String(process.pid));
const deadline = Date.now() + 60000;
while (!existsSync(join(dir, 'loaded')) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
process.exit(0);
`;

test('Low 1 (round 1 of the orphan flake): a test file\'s child that outlives the file still takes its live runner for alive', { timeout: 120000 }, async () => {
  // Review round 1, Low 1: the runner check by parent pid is for the test file itself. A child of the file inherits
  // NODE_TEST_CONTEXT and the run's key; once the file has exited its parent changes, but its runner is still running.
  const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  started.push(runner);
  const dir = mkdtempSync(join(tmpdir(), 'pg-shared-grandchild-'));
  made.push(dir);
  const runDir = join(tmpdir(), `ebook-pg-run-p${runner.pid}`);
  const file = spawn(process.execPath, ['-e', FILE_OF_GRANDCHILD], {
    stdio: 'ignore',
    env: {
      ...cleanEnv({ FIXTURE_HELPER: pathToFileURL(PG_HELPER).href, FIXTURE_DIR: dir, GRANDCHILD }),
      NODE_TEST_CONTEXT: 'child-v8',
      EBOOK_TEST_PG_RUN: `p${runner.pid}`,
    },
  });
  started.push(file);
  await new Promise((resolve) => file.on('exit', resolve));
  await waitFor('the child to answer', () => whole(join(dir, 'result')) !== undefined, 90000);
  const result = whole(join(dir, 'result'));
  assert.equal(whole(join(dir, 'loaded')).parent, whole(join(dir, 'file')), 'the child loaded the helper after the file had exited: the staging did not stage a file\'s child');
  runner.kill('SIGTERM');
  assert.equal(result.error, undefined, `the child took its live runner for gone: ${result.error}`);
  assert.match(result.url ?? '', /^postgres:/);
  await gone(runDir);
});

test('Medium 2: a start that fails removes the run folder and its data, and says why', { timeout: 120000 }, async () => {
  const { exited, said } = await child('fail');
  await exited;
  assert.match(said.error ?? '', /could not start/);
  assert.equal(said.left, false, 'the run folder was left after the failed start');
  assert.ok(!existsSync(said.runDir));
});

/**
 * A preload that makes a slow machine of every machine: a write straight to `lock/error` creates the file empty, then
 * takes 1.5 s to put its text in, the way an owner preempted between open and write does, and notes in `<dir>/removed`
 * if the empty file was removed meanwhile. A write to any other path, and a rename, are untouched. Loaded through
 * NODE_OPTIONS, so the owner the helper spawns has it too.
 */
const slowErrorWrite = () => {
  const dir = freshRunDir();
  const preload = join(dir, 'slow-error.cjs');
  writeFileSync(
    preload,
    `const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const real = fs.writeFileSync;
fs.writeFileSync = (path, data, options) => {
  if (String(path).endsWith('/lock/error')) {
    real(path, '');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    if (!fs.existsSync(path)) real(${JSON.stringify(join(dir, 'removed'))}, path);
  }
  return real(path, data, options);
};
syncBuiltinESMExports();`,
  );
  return { preload, removed: join(dir, 'removed') };
};

test('Medium 2 (flake): a start that fails says why even when the owner is slow to write its error', { timeout: 120000 }, async () => {
  // Before: the owner made `lock/error` empty and then filled it; a waiter that looked in between read an unreadable file,
  // took it for an old one and removed the folder under the owner, which then wrote into a folder that was gone, or into
  // a second owner's. The caller got the second owner's database, or an error that was not the start's.
  const slow = slowErrorWrite();
  const { exited, said } = await child('fail', { NODE_OPTIONS: `--require=${slow.preload}` });
  await exited;
  assert.ok(!existsSync(slow.removed), `the waiter removed an error file the owner was still writing: ${existsSync(slow.removed) ? readFileSync(slow.removed, 'utf8') : ''}`);
  assert.match(said.error ?? '', /could not start/, `the call answered: ${said.error ?? said.url}`);
  assert.equal(said.left, false, 'the run folder was left after the failed start');
  assert.ok(!existsSync(said.runDir));
});

/**
 * Two preloads that stage a peer waiter's bad luck. The owner's rename of its error into `lock/error` waits for a gate
 * file. The waiter's first read of `lock/error` opens the gate, waits until the owner has written the error and exited,
 * and then answers "not there", which is what a read made just before the owner's write saw: the waiter was preempted
 * between that read and its next look at the owner. Loaded into the waiter through NODE_OPTIONS.
 */
const peerRace = () => {
  const dir = freshRunDir();
  const gate = join(dir, 'gate');
  const owner = join(dir, 'owner.cjs');
  const waiter = join(dir, 'waiter.cjs');
  const sleep = `const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);`;
  writeFileSync(
    owner,
    `const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
${sleep}
const real = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to).endsWith('/lock/error')) for (let i = 0; i < 1500 && !fs.existsSync(${JSON.stringify(gate)}); i++) sleep(20);
  return real(from, to);
};
syncBuiltinESMExports();`,
  );
  writeFileSync(
    waiter,
    `const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
${sleep}
const real = fs.readFileSync;
let done = false;
fs.readFileSync = (file, options) => {
  const lock = path.dirname(String(file));
  if (!done && String(file).endsWith('/lock/error') && fs.existsSync(path.join(lock, 'pid'))) {
    done = true;
    fs.writeFileSync(${JSON.stringify(gate)}, '');
    const owner = Number(real(path.join(lock, 'pid'), 'utf8'));
    for (let i = 0; i < 1500; i++) {
      let gone = false;
      try { process.kill(owner, 0); } catch { gone = true; }
      if (gone && fs.existsSync(String(file))) break;
      sleep(20);
    }
    throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
  }
  return real(file, options);
};
syncBuiltinESMExports();`,
  );
  return { owner, waiter };
};

/**
 * The staging of `peerRace` on a run folder whose start fails: an owner started by hand, and a peer caller of its run.
 * `late`: the peer is spawned only once the owner has failed and stamped its error's time (`at`, in `lock/error.tmp`, the
 * rename still held by the gate), and the clock has passed that time; so the peer's call begins after the error's `at`.
 */
async function stagedPeer(late: boolean) {
  const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  started.push(runner);
  const runDir = join(tmpdir(), `ebook-pg-run-p${runner.pid}`);
  made.push(runDir);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'data'), 'a file where the data folder goes');
  const spies = peerRace();
  const { proc, exited } = ownerOf(runDir, runner.pid!, { preload: spies.owner, log: '' });
  writeFileSync(join(runDir, 'lock', 'pid'), String(proc.pid));
  if (late) {
    const stamped = (): number | null => {
      try {
        return (JSON.parse(readFileSync(join(runDir, 'lock', 'error.tmp'), 'utf8')) as { at: number }).at;
      } catch {
        return null;
      }
    };
    await waitFor('the owner to stamp its error', () => stamped() !== null, 60000);
    const at = stamped()!;
    await waitFor('the clock to pass the error\'s time', () => Date.now() > at);
  }
  const peer = await child('peer', { PEER_RUN: `p${runner.pid}`, NODE_OPTIONS: `--require=${spies.waiter}` });
  await peer.exited;
  await exited;
  runner.kill('SIGTERM');
  return { runDir, said: peer.said };
}

test('Low 1 (flake): a peer that read no error just before the owner wrote it and exited still gets the start\'s error', { timeout: 120000 }, async () => {
  // Before: the waiter read `lock/error` (not there yet), then found the owner dead, took the folder for a dead run's and
  // removed it, error and `data` file with it; a second owner then started in a folder with nothing wrong and succeeded.
  const { runDir, said } = await stagedPeer(false);
  assert.match(said.error ?? '', /could not start/, `the call answered: ${said.error ?? said.url}`);
  assert.equal(said.left, false, 'the run folder was left after the failed start');
  await gone(runDir);
});

test('Low 1 (flake, late peer): a peer whose call began after the owner stamped its error, and saw the owner, gets that error', { timeout: 120000 }, async () => {
  // bug-pg-shared-start-error-flake-recurs (CI run 52834802919): under load the owner failed, and stamped its error's `at`,
  // before the peer's call began. The peer saw the owner alive, then dead with an error older than its own start, took the
  // error for one from before the call, removed the folder and its `data` file, and a second owner started and served it.
  const { runDir, said } = await stagedPeer(true);
  assert.match(said.error ?? '', /could not start/, `the call answered: ${said.error ?? said.url}`);
  assert.equal(said.left, false, 'the run folder was left after the failed start');
  await gone(runDir);
});

test('Low 1 (flake, reused pid): an error whose owner pid is alive again, as another process, is an old one', { timeout: 120000 }, async () => {
  // Review round 1, Low 1: an owner failed and its error was never read; its pid now belongs to another live process. A new
  // call that finds that pid in `lock/pid`, alive, must not take the old error for its own: it starts a fresh owner.
  const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const reused = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  started.push(runner, reused);
  const runDir = join(tmpdir(), `ebook-pg-run-p${runner.pid}`);
  made.push(runDir);
  mkdirSync(join(runDir, 'lock'), { recursive: true });
  writeFileSync(join(runDir, 'lock', 'pid'), String(reused.pid));
  writeFileSync(join(runDir, 'lock', 'error'), JSON.stringify({ at: Date.now() - 60_000, owner: reused.pid, message: 'an old failure' }));
  const peer = await child('peer', { PEER_RUN: `p${runner.pid}` });
  reused.kill('SIGTERM');
  runner.kill('SIGTERM');
  await peer.exited;
  assert.equal(peer.said.error, undefined, `the call reported the old error: ${peer.said.error}`);
  assert.match(peer.said.url ?? '', /^postgres:/);
  await gone(runDir);
});

test('Medium 2: an error file left by an earlier run does not fail a new one', { timeout: 120000 }, async () => {
  const { exited, said } = await child('stale');
  await exited;
  assert.equal(said.error, undefined);
  assert.match(said.url ?? '', /^postgres:/);
  // A plain-text error is cleared at the helper's first round, as unreadable; only the 30 s rule for an old lock would clear
  // it later. What is timed is that one decision, never a cluster start, so the limit does not depend on the machine's load.
  assert.ok(said.staleGoneMs !== undefined && said.staleGoneMs < 20_000, `the stale error was still there after ${said.staleGoneMs} ms`);
  await gone(said.runDir);
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  test(`Medium 3: ${signal} to the owner leaves no run folder or Postgres, every time`, { timeout: 180000 }, async () => {
    const rounds = await Promise.all([1, 2, 3, 4].map(() => child('serve')));
    for (const { said } of rounds) assert.ok(said.owner, said.error);
    for (const { said } of rounds) process.kill(said.owner!, signal);
    for (const { said } of rounds) await gone(said.runDir);
    for (const { proc } of rounds) proc.kill('SIGTERM');
  });
}

// ---- round 2 of the review: a runner that dies mid-call, a signal while starting, three cleanup branches -------------------

/** The owner process, run by hand on a run folder of its own, watching `watch`. */
function ownerOf(runDir: string, watch: number, spy?: { preload: string; log: string }) {
  mkdirSync(join(runDir, 'lock'), { recursive: true });
  const proc = spawn(process.execPath, [...(spy ? ['--require', spy.preload] : []), PG_HELPER, '--run-owner', runDir, String(watch)], {
    stdio: 'ignore',
    env: cleanEnv(spy ? { RM_LOG: spy.log } : {}),
  });
  started.push(proc);
  const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
  return { proc, exited };
}
const freshRunDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-pg-run-owner-'));
  made.push(dir);
  return dir;
};
/** The pid of a process that has already ended. */
async function deadPid(): Promise<number> {
  const proc = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await new Promise((resolve) => proc.on('exit', resolve));
  return proc.pid!;
}

test('Low 1: a runner that dies while startTestPg waits gives "runner is gone" at once, with one owner at most', { timeout: 120000 }, async () => {
  const { exited, said } = await child('dying');
  await exited;
  assert.match(said.error ?? '', /is gone/, `the call answered: ${said.error ?? said.url}`);
  assert.ok((said.ms ?? Infinity) < 30_000, `the call took ${said.ms} ms`);
  assert.ok((said.owners ?? 99) <= 1, `${said.owners} owners were started for a runner that was gone`);
  await gone(said.runDir);
});

test('Low 2: SIGTERM to an owner that is still starting leaves no folder, no initdb and no Postgres', { timeout: 120000 }, async () => {
  const runDir = freshRunDir();
  const { proc, exited } = ownerOf(runDir, process.pid);
  await waitFor('initdb to begin', () => existsSync(join(runDir, 'data')), 60000);
  proc.kill('SIGTERM');
  await exited;
  await gone(runDir);
});

test('Low 2: SIGTERM to the owner while it starts does not fail the caller', { timeout: 120000 }, async () => {
  const proc = spawn(process.execPath, ['--input-type=module', '-e', CHILD], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: cleanEnv({ FIXTURE_HELPER: pathToFileURL(PG_HELPER).href, CHILD_MODE: 'serve' }),
  });
  started.push(proc);
  let text = '';
  proc.stdout!.on('data', (d) => (text += d));
  const runDir = join(tmpdir(), `ebook-pg-run-p${proc.pid}`);
  const clusterOwner = (): number | null => {
    try {
      return (JSON.parse(readFileSync(join(runDir, 'cluster.json'), 'utf8')) as { owner: number }).owner;
    } catch {
      return null;
    }
  };
  // Every owner that ever served this run, noted every 2 ms: a serving owner stays in cluster.json at least until its
  // cluster is stopped, which takes far longer than that.
  const served = new Set<number>();
  const sampler = setInterval(() => {
    const owner = clusterOwner();
    if (owner) served.add(owner);
  }, 2);
  try {
    await waitFor('the owner to be started', () => existsSync(join(runDir, 'lock', 'pid')), 60000);
    const first = Number(readFileSync(join(runDir, 'lock', 'pid'), 'utf8'));
    // A fine step: initdb takes seconds, and the signal must reach the owner inside that time.
    const deadline = Date.now() + 60000;
    while (!existsSync(join(runDir, 'data'))) {
      if (Date.now() > deadline) assert.fail('timed out waiting for initdb to begin');
      await new Promise((r) => setTimeout(r, 2));
    }
    assert.equal(clusterOwner(), null, 'the first owner was already serving when initdb was seen: the signal cannot reach a starting owner');
    process.kill(first, 'SIGTERM');
    await waitFor('the caller to answer', () => text.includes('\n'), 90000);
    const said = JSON.parse(text.trim()) as Said;
    assert.equal(said.error, undefined);
    assert.match(said.url ?? '', /^postgres:/);
    assert.ok(!served.has(first), `owner ${first} was already serving before the signal reached it: the test did not test a starting owner`);
    const second = clusterOwner();
    assert.ok(second && second !== first, 'a second owner did not serve the caller');
    assert.equal(said.owner, second, 'the caller was not served by the second owner');
  } finally {
    clearInterval(sampler);
  }
  proc.kill('SIGTERM');
  await gone(runDir);
});

/** A copy of fs.rmSync that notes each path it is asked to remove, loaded into an owner with `--require`. */
const rmSpy = () => {
  const dir = freshRunDir();
  const preload = join(dir, 'spy.cjs');
  writeFileSync(
    preload,
    `const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const real = fs.rmSync;
fs.rmSync = (path, options) => { fs.appendFileSync(process.env.RM_LOG, path + '\\n'); return real(path, options); };
syncBuiltinESMExports();`,
  );
  return { preload, log: join(dir, 'rm.log') };
};
const removed = (log: string, runDir: string) =>
  (existsSync(log) ? readFileSync(log, 'utf8').split('\n') : []).filter((p) => p === runDir || p.startsWith(runDir + '/'));

/** A run folder as an owner leaves it: its lock, cluster.json and a data folder with files in it. */
const builtRunDir = () => {
  const runDir = freshRunDir();
  mkdirSync(join(runDir, 'lock'));
  writeFileSync(join(runDir, 'lock', 'pid'), '1');
  writeFileSync(join(runDir, 'cluster.json'), '{}');
  mkdirSync(join(runDir, 'data', 'base'), { recursive: true });
  for (let i = 0; i < 20; i++) writeFileSync(join(runDir, 'data', 'base', `f${i}`), 'x');
  return runDir;
};

test('Low 2 (AC1): removeOwnedRunDir removes `lock` last, when everything else in the folder is already gone', { timeout: 20000 }, () => {
  assert.equal(typeof helper.removeOwnedRunDir, 'function', 'the helper does not export removeOwnedRunDir');
  const runDir = builtRunDir();
  const lock = join(runDir, 'lock');
  const calls: { path: string; othersLeft: string[] }[] = [];
  helper.removeOwnedRunDir(runDir, (path) => {
    calls.push({ path, othersLeft: readdirSync(runDir).filter((n) => join(runDir, n) !== lock && join(runDir, n) !== path) });
    rmSync(path, { recursive: true, force: true });
  });
  const lockCalls = calls.filter((c) => c.path === lock);
  assert.equal(lockCalls.length, 1, `lock was removed by ${lockCalls.length} calls: ${calls.map((c) => c.path)}`);
  assert.equal(calls[calls.length - 1].path, lock, 'lock was not the last thing removed');
  assert.deepEqual(lockCalls[0].othersLeft, [], 'something else was still in the folder when lock was removed');
  assert.ok(!existsSync(runDir), 'the folder was left');
});

test('Low 2 (AC1): removeOwnedRunDir leaves a lock that a waiter made in the folder after its own was removed', { timeout: 20000 }, () => {
  assert.equal(typeof helper.removeOwnedRunDir, 'function', 'the helper does not export removeOwnedRunDir');
  const runDir = builtRunDir();
  const lock = join(runDir, 'lock');
  helper.removeOwnedRunDir(runDir, (path) => {
    rmSync(path, { recursive: true, force: true });
    if (path === lock) {
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), '2');
    }
  });
  assert.equal(readFileSync(join(lock, 'pid'), 'utf8'), '2', 'the new owner\'s lock was removed with the folder');
});

test('Low 2 (AC1): an owner whose runner is gone removes its folder through removeOwnedRunDir, not in one call', { timeout: 60000 }, async () => {
  const runDir = freshRunDir();
  const spy = rmSpy();
  const { exited } = ownerOf(runDir, await deadPid(), spy);
  assert.equal(await exited, 0);
  assert.deepEqual(removed(spy.log, runDir), [join(runDir, 'lock')]);
  assert.ok(!existsSync(runDir));
});

test('Low 2 (AC1): an owner that exits on SIGTERM removes its folder through removeOwnedRunDir, with `lock` last', { timeout: 120000 }, async () => {
  const runDir = freshRunDir();
  const spy = rmSpy();
  const { proc, exited } = ownerOf(runDir, process.pid, spy);
  await waitFor('the owner to serve', () => existsSync(join(runDir, 'cluster.json')), 60000);
  proc.kill('SIGTERM');
  assert.equal(await exited, 0);
  const calls = removed(spy.log, runDir);
  assert.ok(!calls.includes(runDir), 'the folder was removed in one call');
  assert.ok(calls.includes(join(runDir, 'cluster.json')), `cluster.json was not removed by the helper: ${calls}`);
  assert.equal(calls[calls.length - 1], join(runDir, 'lock'), `lock was not the last thing removed: ${calls}`);
  assert.ok(!existsSync(runDir));
});

test('Low 3 (the owner\'s runner check): an owner whose runner is gone starts no cluster and removes its folder', { timeout: 120000 }, async () => {
  const runDir = freshRunDir();
  const { exited } = ownerOf(runDir, await deadPid());
  let initdbBegan = false;
  let done = false;
  void exited.then(() => (done = true));
  while (!done) {
    if (existsSync(join(runDir, 'data'))) initdbBegan = true;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(initdbBegan, false, 'the owner started a cluster for a runner that was gone');
  assert.equal(await exited, 0);
  assert.ok(!existsSync(runDir));
});

test('Low 3 (the owner\'s failed start): the owner keeps no data folder, and leaves its error where the waiter reads it', { timeout: 120000 }, async () => {
  const runDir = freshRunDir();
  writeFileSync(join(runDir, 'data'), 'a file where the data folder goes');
  const { exited } = ownerOf(runDir, process.pid);
  assert.equal(await exited, 1);
  assert.ok(!existsSync(join(runDir, 'data')), 'the data folder was kept after the failed start');
  const failure = JSON.parse(readFileSync(join(runDir, 'lock', 'error'), 'utf8'));
  assert.equal(typeof failure.at, 'number');
  assert.ok(String(failure.message).length > 0);
});
