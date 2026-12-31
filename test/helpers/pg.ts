import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

export type TestPg = { url: string; stop: () => Promise<void> };

/*
 * One embedded Postgres 17 (the `embedded-postgres` package, ADR 0002 Decision 6) per test RUN, and one database per
 * `startTestPg()` call. A run is what `node --test` starts: its test files are child processes, so the cluster is held
 * by a small detached "owner" process (this file, run as a script) that outlives the file that started it and stops the
 * cluster, and deletes its folder, once the runner is gone: at the end, on a failed test, on SIGINT or SIGKILL.
 * Nothing here changes how `npm test` runs files (ADR 0010 Decision 8); a hand run of one file gets its own run.
 */

const PREFIX = 'ebook-pg-run-';
const WATCH_MS = 100;

/** True only for a process of ours that is running: a pid we may not signal (EPERM, as launchd's 1) is never our runner. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Taken when this file is loaded, before any test runs: a runner killed later leaves `process.ppid` at 1, and a run
// keyed by that would watch launchd and never end.
const RUNNER_IS_PARENT = Boolean(process.env.NODE_TEST_CONTEXT);
const RUNNER = RUNNER_IS_PARENT ? process.ppid : process.pid;

/**
 * True once the run's runner is gone. A runner that has died but is not reaped yet (its parent is slow, as on a loaded
 * machine) still answers `kill(pid, 0)`. A test file sees that death at once: the runner is its parent, and a process
 * whose parent died has been given another one.
 */
const runnerGone = (watch: number): boolean =>
  !(watch > 1) || !alive(watch) || (RUNNER_IS_PARENT && watch === RUNNER && process.ppid !== RUNNER);

/** The run's key: the runner's pid inside `node --test`, this process's own pid for a bare `node file`. */
const runKey = (): string => {
  process.env.EBOOK_TEST_PG_RUN ??= `p${RUNNER}`;
  return process.env.EBOOK_TEST_PG_RUN;
};

/** The folder that holds this run's cluster. A child the test spawns inherits the key, so it joins the same run. */
export const testPgRunDir = (): string => join(tmpdir(), PREFIX + runKey());

type Cluster = { port: number; owner: number };
const readCluster = (runDir: string): Cluster | null => {
  try {
    return JSON.parse(readFileSync(join(runDir, 'cluster.json'), 'utf8')) as Cluster;
  } catch {
    return null;
  }
};
/** The owner's account of a start that failed (`owner`: its pid); anything else in `lock/error` is an earlier run's leftover. */
const readFailure = (runDir: string): { at: number; message: string; owner?: number } | null => {
  try {
    const failure = JSON.parse(readFileSync(join(runDir, 'lock', 'error'), 'utf8'));
    return typeof failure.at === 'number' && typeof failure.message === 'string' ? failure : null;
  } catch {
    return null;
  }
};
const modified = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};
const readPid = (file: string): number | null => {
  try {
    return Number(readFileSync(file, 'utf8')) || null;
  } catch {
    return null;
  }
};

async function ensureCluster(): Promise<number> {
  const runDir = testPgRunDir();
  const watch = Number(runKey().slice(1));
  const startedAt = Date.now();
  const deadline = startedAt + 90_000;
  // The owners this call saw running, or started. An error one of them wrote is this call's, whatever its `at`: the owner
  // was still there after the call began. Its `at` alone cannot say so: an owner can fail, and stamp `at`, before the
  // call begins, and still be there, writing the error, when the call first looks.
  const seen = new Set<number>();
  for (;;) {
    // Every round, not once: a runner that dies while this call waits would otherwise leave each new owner to find it
    // gone, remove the folder and exit, and this loop to start another until the deadline.
    if (runnerGone(watch)) {
      throw new Error(`The test runner (pid ${watch}) is gone: no shared test Postgres is started or joined for it.`);
    }
    // The order matters for a caller that is not the owner's parent: what the owner leaves behind (cluster.json, the
    // error) is read only after its liveness is seen, so an owner seen dead has already written it; and whether the
    // error file exists is seen before its text is read, so a file that is there but unreadable is an old one's.
    const starter = readPid(join(runDir, 'lock', 'pid'));
    const starterGone = starter !== null && !alive(starter);
    // Only an owner seen alive while no error was there yet: an error already there when its pid is seen alive is from
    // before that process (a pid reused after the owner that wrote it died), not one this call saw being written.
    if (starter !== null && !starterGone && modified(join(runDir, 'lock', 'error')) === 0) seen.add(starter);
    const cluster = readCluster(runDir);
    if (cluster && alive(cluster.owner)) return cluster.port;
    const errorSeen = modified(join(runDir, 'lock', 'error')) > 0;
    const failure = readFailure(runDir);
    if (failure && (failure.at >= startedAt || (failure.owner !== undefined && seen.has(failure.owner)))) {
      rmSync(runDir, { recursive: true, force: true });
      throw new Error(`The shared test Postgres could not start: ${failure.message}`);
    }
    const stale =
      failure !== null || // an error from before this call: an earlier run's, or one already reported
      cluster !== null || // its owner is gone
      starterGone ||
      (starter === null && modified(join(runDir, 'lock')) > 0 && Date.now() - modified(join(runDir, 'lock')) > 30_000) ||
      (errorSeen && failure === null);
    if (stale) rmSync(runDir, { recursive: true, force: true }); // this run's own folder, left behind
    mkdirSync(runDir, { recursive: true });
    try {
      mkdirSync(join(runDir, 'lock'));
      const owner = spawn(process.execPath, [fileURLToPath(import.meta.url), '--run-owner', runDir, String(watch)], {
        detached: true,
        stdio: 'ignore',
      });
      owner.unref();
      if (owner.pid !== undefined) seen.add(owner.pid);
      writeFileSync(join(runDir, 'lock', 'pid'), String(owner.pid));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if (Date.now() > deadline) throw new Error(`The shared test Postgres did not come up in ${runDir}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function admin(port: number, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/postgres` });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

let counter = 0;

/** A real Postgres 17 database of its own, on the run's one cluster, for tests that need SQL. */
export async function startTestPg(): Promise<TestPg> {
  const port = await ensureCluster();
  const name = `t_${process.pid}_${++counter}_${Math.random().toString(36).slice(2, 8)}`;
  await admin(port, `create database ${name}`);
  let dropped = false;
  return {
    url: `postgres://postgres:postgres@localhost:${port}/${name}`,
    stop: async () => {
      if (dropped) return;
      dropped = true;
      await admin(port, `drop database if exists ${name} with (force)`);
    },
  };
}

/**
 * Deletes the owner's run folder with `lock` last. `lock/pid` is what tells a waiter that an owner is still there: with
 * `lock` gone first, a waiter would start a second owner while this one is still deleting `data/`, and its initdb would
 * collide with the deletion. `remove` is the one call that deletes a path: a test passes its own to see the order. The
 * folder itself is removed only if it is empty: by then a waiter may have made a new `lock` in it, and that belongs to
 * the new owner.
 */
export function removeOwnedRunDir(
  runDir: string,
  remove: (path: string) => void = (path) => rmSync(path, { recursive: true, force: true }),
): void {
  try {
    for (const name of readdirSync(runDir)) if (name !== 'lock') remove(join(runDir, name));
    remove(join(runDir, 'lock'));
    rmdirSync(runDir);
  } catch {
    /* gone already, or a new owner's lock is in it */
  }
}

/** The owner process: starts the cluster, then stops it and removes `runDir` once `watch` (the runner) is gone. */
async function ownRun(runDir: string, watch: number): Promise<void> {
  let cluster: EmbeddedPostgres | undefined;
  let starting: Promise<void> | undefined;
  let stopping = false;
  let finishing = false;
  // Set before anything is started, so that no way out of this process leaves the folder behind. A signal that arrives
  // while initdb runs must not end this process early: initdb would go on writing into a folder nobody owns.
  const removeRunDir = () => removeOwnedRunDir(runDir);
  process.on('exit', removeRunDir);
  const finish = async () => {
    if (finishing) return;
    finishing = true;
    await starting?.catch(() => {});
    await cluster?.stop().catch(() => {});
    process.exit(0);
  };
  // embedded-postgres's own exit hook stops the cluster and exits on these signals, without waiting for a start in
  // progress. Here the owner answers them itself: `finish` waits for the start, then stops and cleans up.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.removeAllListeners(signal);
    process.on(signal, () => {
      stopping = true;
      void finish();
    });
  }
  if (!alive(watch)) {
    removeOwnedRunDir(runDir);
    process.exit(0);
  }
  try {
    const port = 20000 + Math.floor(Math.random() * 20000);
    cluster = new EmbeddedPostgres({
      databaseDir: join(runDir, 'data'),
      port,
      user: 'postgres',
      password: 'postgres',
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    const booting = cluster;
    starting = (async () => {
      await booting.initialise();
      if (!stopping) await booting.start();
    })();
    await starting;
    if (stopping) return finish();
    writeFileSync(join(runDir, 'cluster.tmp'), JSON.stringify({ port, owner: process.pid }));
    renameSync(join(runDir, 'cluster.tmp'), join(runDir, 'cluster.json'));
  } catch (e) {
    if (stopping) return finish();
    // A failed start keeps the run folder: the waiter reads `lock/error` there.
    process.off('exit', removeRunDir);
    await cluster?.stop().catch(() => {});
    rmSync(join(runDir, 'data'), { recursive: true, force: true });
    // Written whole, then renamed into place (as cluster.json is): a waiter that read `lock/error` between the file's
    // creation and its text would take it for an old one and remove the folder under this process.
    const failure = { at: Date.now(), owner: process.pid, message: String((e as Error).message ?? e) };
    writeFileSync(join(runDir, 'lock', 'error.tmp'), JSON.stringify(failure));
    renameSync(join(runDir, 'lock', 'error.tmp'), join(runDir, 'lock', 'error'));
    process.exit(1);
  }
  setInterval(() => {
    if (!alive(watch)) void finish();
  }, WATCH_MS);
}

if (process.argv[2] === '--run-owner' && process.argv[1] === fileURLToPath(import.meta.url)) {
  await ownRun(process.argv[3], Number(process.argv[4]));
}
